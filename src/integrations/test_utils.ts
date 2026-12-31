/*
 * Adapted from @adonisjs/lucid by the AdonisJS core team, MIT license
 */

import type { ApplicationService } from '@adonisjs/core/types'

import { MongoDatabase } from '../database/main.ts'
import type { MongoConfig } from '../types/database.ts'

declare module '@adonisjs/core/test_utils' {
  export interface TestUtils {
    /**
     * Helpers for the database of the given connection, or of the default one
     */
    mongo(connectionName?: string): MongoTestUtils
  }
}

/**
 * Prepares the database while testing. The hooks return their cleanup function.
 */
export class MongoTestUtils {
  constructor(
    protected app: ApplicationService,
    protected connectionName?: string
  ) {}

  async #runCommand(commandName: string, args: string[] = []) {
    if (this.connectionName) {
      args.push(`--connection=${this.connectionName}`)
    }

    const ace = await this.app.container.make('ace')
    const command = await ace.exec(commandName, args)
    if (!command.exitCode) {
      return
    }

    if (command.error) {
      throw command.error
    } else {
      throw new Error(`"${commandName}" failed`)
    }
  }

  async #connection() {
    const mongo = await this.app.container.make(MongoDatabase)
    return mongo.connection(this.connectionName)
  }

  /**
   * Collections and views of the database of the connection, without the ones
   * of the server
   */
  async #collections() {
    const connection = await this.#connection()
    const collections = await connection.queryClient.execute(
      { collection: '', operation: 'listCollections', command: {} },
      () => connection.db.listCollections().toArray()
    )

    return collections.filter(({ name }) => !name.startsWith('system.'))
  }

  /**
   * Collections that record the migrations
   */
  async #migrationCollections(): Promise<string[]> {
    const connection = await this.#connection()
    const config = this.app.config.get<MongoConfig | undefined>('mongodb')
    const custom = (config?.connections[connection.name] as any)?.migrations?.collectionName

    return ['adonis_schema', 'adonis_schema_lock', ...(custom ? [custom, `${custom}_lock`] : [])]
  }

  async #deleteDocuments() {
    const connection = await this.#connection()
    const kept = await this.#migrationCollections()

    for (const { name, type } of await this.#collections()) {
      if (type !== 'view' && !kept.includes(name)) {
        await connection.from(name).delete()
      }
    }
  }

  /**
   * Runs the migrations. The returned function empties the collections, and
   * keeps their indexes and validators.
   */
  async truncate() {
    await this.#runCommand('mongo:migrate')
    return () => this.#deleteDocuments()
  }

  /**
   * Drops all the collections and views of the database
   */
  async wipe(): Promise<void> {
    const connection = await this.#connection()

    for (const { name } of await this.#collections()) {
      await connection.queryClient.execute(
        { collection: name, operation: 'drop', command: {} },
        () => connection.db.dropCollection(name)
      )
    }
  }

  async seed() {
    await this.#runCommand('mongo:seed')
  }

  /**
   * Runs the migrations. The returned function rolls all of them back.
   */
  async migrate() {
    await this.#runCommand('mongo:migrate')
    return () => this.#runCommand('mongo:reset')
  }
}

/**
 * Adds "testUtils.mongo()"
 */
export function registerTestUtils(app: ApplicationService) {
  app.container.resolving('testUtils', async () => {
    const { TestUtils } = await import('@adonisjs/core/test_utils')

    TestUtils.macro('mongo', (connectionName?: string) => {
      return new MongoTestUtils(app, connectionName)
    })
  })
}
