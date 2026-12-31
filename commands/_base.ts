/*
 * Adapted from the migration commands of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

import type { MongoDatabase } from '../src/database/main.ts'
import { MigrationRunner } from '../src/migration/runner.ts'
import type { MigratedFileNode, MigratorOptions } from '../src/types/migration.ts'

/**
 * Base class of the commands that use a connection
 */
export abstract class MongoCommand extends BaseCommand {
  static options: CommandOptions = { startApp: true }

  declare connection?: string
  declare force?: boolean

  /**
   * Returns the database, unless the connection does not exist
   */
  protected async database(): Promise<MongoDatabase | undefined> {
    const db = await this.app.container.make('mongo.db')
    const name = this.connection || db.primaryConnectionName

    if (!Object.hasOwn(db.config.connections, name)) {
      this.logger.error(
        `"${name}" is not a valid connection name. Double check the "config/mongodb.ts" file`
      )
      this.exitCode = 1
      return
    }

    return db
  }

  /**
   * Asks before changing a database in production
   */
  protected async hasConsent(): Promise<boolean> {
    if (!this.app.inProduction || this.force) {
      return true
    }

    try {
      return await this.prompt.confirm('You are in production environment. Want to continue?')
    } catch {
      return false
    }
  }

  /**
   * Runs another command, and takes its failure
   */
  protected async execute(command: string, args: string[]): Promise<boolean> {
    const result = await this.kernel.exec(command, args)
    this.exitCode = result.exitCode
    this.error = result.error
    return !result.exitCode
  }

  protected sharedArgs(): string[] {
    return this.connection ? [`--connection=${this.connection}`] : []
  }

  protected async migrate(options: MigratorOptions): Promise<void> {
    const db = await this.database()
    if (!db || !(await this.hasConsent())) {
      return
    }

    const migrator = new MigrationRunner(db, this.app, options)
    const isUp = migrator.direction === 'up'
    const print = (label: string, { file }: MigratedFileNode) =>
      this.logger.log(`${label} ${file.name}`)

    migrator.on('migration:completed', (file) => print(isUp ? 'migrated' : 'reverted', file))
    migrator.on('migration:error', (file) => print('error', file))

    await migrator.run()

    if (migrator.status === 'skipped') {
      this.logger.log(isUp ? 'Already up to date' : 'Already at latest batch')
    }
    if (migrator.error) {
      this.logger.error(migrator.error.message)
      if (Object.values(migrator.migratedFiles).some(({ status }) => status === 'error')) {
        this.logger.warning(
          'Migrations are not atomic. Undo the changes made by the failed one before running it again'
        )
      }
      this.exitCode = 1
    }
  }
}
