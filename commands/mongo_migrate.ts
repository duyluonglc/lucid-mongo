import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'

export default class MongoMigrate extends MongoCommand {
  static commandName = 'mongo:migrate'
  static description = 'Migrate the MongoDB database by running the pending migrations'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Explicitly force the command to run in production' })
  declare force: boolean

  @flags.boolean({ description: 'Disable the lock that prevents concurrent migrations' })
  declare disableLocks: boolean

  async run() {
    await this.migrate({
      direction: 'up',
      connectionName: this.connection,
      disableLocks: this.disableLocks,
    })
  }
}
