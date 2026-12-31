import type { Document } from 'mongodb'

import * as errors from '../errors.ts'
import { migratorConfig } from './source.ts'
import { migrationCollections } from './runner.ts'
import { SchemaCommands } from '../schema/schema_builder.ts'
import type { QueryClient } from '../client/query_client.ts'

const SERVER_DATABASES = ['admin', 'local', 'config']

/**
 * Collections and views of the application. The "system." ones belong to the
 * server
 */
async function userCollections(client: QueryClient): Promise<Document[]> {
  if (SERVER_DATABASES.includes(client.connection.databaseName)) {
    throw new errors.E_INVALID_MONGO_QUERY([
      `Cannot clear the "${client.connection.databaseName}" database, it belongs to the server`,
    ])
  }

  const collections = await new SchemaCommands(client).listCollections()
  const [vaultDatabase, ...vault] = client.connection.encryption?.keyVaultNamespace.split('.') ?? []
  const keyVault = vaultDatabase === client.connection.databaseName ? vault.join('.') : undefined

  /**
   * The data keys are kept, since the encrypted values of a backup are lost
   * without them. The "enxcol_." collections belong to Queryable Encryption, and
   * they are dropped along with their owner.
   */
  return collections.filter(
    ({ name }) => !name.startsWith('system.') && !name.startsWith('enxcol_.') && name !== keyVault
  )
}

/**
 * Drops the collections and the views of the database of the connection
 */
export async function wipeDatabase(client: QueryClient): Promise<string[]> {
  const commands = new SchemaCommands(client)
  const collections = await userCollections(client)
  const names = collections.map(({ name }) => name)

  for (const name of names) {
    await commands.dropCollection(name)
  }
  return names
}

/**
 * Removes the documents of all the collections, except the ones of the migrator
 */
export async function truncateDatabase(client: QueryClient): Promise<string[]> {
  const commands = new SchemaCommands(client)
  const skipped = Object.values(migrationCollections(migratorConfig(client.connection.config)))
  const truncated: string[] = []

  for (const { name, type, options } of await userCollections(client)) {
    if (type === 'view' || skipped.includes(name)) {
      continue
    }

    /**
     * Documents of a capped collection can not be deleted, so it is created again
     */
    if (options?.capped) {
      const indexes = await commands.listIndexes(name)
      await commands.dropCollection(name)
      await commands.createCollection(name, options)

      for (const { key, v, ns, ...index } of indexes as Document[]) {
        if (index.name !== '_id_') {
          await commands.createIndex(name, key, index)
        }
      }
    } else {
      await commands.deleteMany(name)
    }

    truncated.push(name)
  }

  return truncated
}
