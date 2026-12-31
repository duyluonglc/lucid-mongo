/*
 * Adapted from @adonisjs/lucid by the AdonisJS core team, MIT license
 */

import type { ApplicationService } from '@adonisjs/core/types'

import { MongoDatabase } from '../database/main.ts'
import { truncateDatabase, wipeDatabase } from '../migration/main.ts'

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

  async #client() {
    const mongo = await this.app.container.make(MongoDatabase)
    return mongo.connection(this.connectionName).queryClient
  }

  /**
   * Runs the migrations. The returned function empties the collections, and
   * keeps their indexes and validators.
   */
  async truncate() {
    await this.#runCommand('mongo:migrate')
    return async () => {
      await truncateDatabase(await this.#client())
    }
  }

  /**
   * Drops all the collections and views of the database
   */
  async wipe(): Promise<void> {
    await wipeDatabase(await this.#client())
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
