import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'

export default class MongoReset extends MongoCommand {
  static commandName = 'mongo:reset'
  static description = 'Rollback all the MongoDB migrations'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Explicitly force the command to run in production' })
  declare force: boolean

  @flags.boolean({ description: 'Disable the lock that prevents concurrent migrations' })
  declare disableLocks: boolean

  async run() {
    await this.migrate({
      direction: 'down',
      batch: 0,
      connectionName: this.connection,
      disableLocks: this.disableLocks,
    })
  }
}
