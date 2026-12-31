import type { ApplicationService } from '@adonisjs/core/types'
import type { Collection } from 'mongodb'

import type { Connection } from '../connection/index.ts'
import type {} from '../../providers/mongodb_provider.ts'

export type MongoStoreOptions = {
  /**
   * Connection of "config/mongodb.ts". Defaults to the primary one
   */
  connectionName?: string

  collection?: string
}

export async function resolveConnection(
  app: ApplicationService,
  name?: string
): Promise<Connection> {
  const mongo = await app.container.make('mongo.db')
  return mongo.connection(name)
}

export async function createIndex(
  connection: Connection,
  collection: string,
  keys: Parameters<Collection['createIndex']>[0],
  options: Parameters<Collection['createIndex']>[1] = {}
): Promise<void> {
  await connection.queryClient.execute(
    { collection, operation: 'createIndex', command: { keys, options } },
    () => connection.collection(collection).createIndex(keys, options)
  )
}

/**
 * Stores can be created for every request, so what has been done is
 * remembered by connection and not by store
 */
const indexed = new WeakMap<Connection, Map<string, Promise<void>>>()

/**
 * Creates the indexes before the first write. A failure is tried again by the
 * next write
 */
export function indexOnce(
  connection: Connection,
  key: string,
  create: () => Promise<void>
): Promise<void> {
  let pending = indexed.get(connection)
  if (!pending) {
    pending = new Map()
    indexed.set(connection, pending)
  }

  let promise = pending.get(key)
  if (!promise) {
    promise = create().catch((error) => {
      pending.delete(key)
      throw error
    })
    pending.set(key, promise)
  }

  return promise
}
