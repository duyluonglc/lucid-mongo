import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'

export default class MongoRollback extends MongoCommand {
  static commandName = 'mongo:rollback'
  static description = 'Rollback the MongoDB migrations of the latest batch'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Explicitly force the command to run in production' })
  declare force: boolean

  @flags.boolean({ description: 'Disable the lock that prevents concurrent migrations' })
  declare disableLocks: boolean

  @flags.number({ description: 'Rollback to this batch. Use 0 to rollback everything' })
  declare batch: number

  @flags.number({ description: 'Number of migrations to revert' })
  declare step: number

  async run() {
    await this.migrate({
      direction: 'down',
      batch: this.batch,
      step: this.step,
      connectionName: this.connection,
      disableLocks: this.disableLocks,
    })
  }
}
