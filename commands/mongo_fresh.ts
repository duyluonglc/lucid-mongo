import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'

export default class MongoFresh extends MongoCommand {
  static commandName = 'mongo:fresh'
  static description = 'Drop all the MongoDB collections, and run the migrations'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Explicitly force the command to run in production' })
  declare force: boolean

  @flags.boolean({ description: 'Disable the lock that prevents concurrent migrations' })
  declare disableLocks: boolean

  @flags.boolean({ description: 'Run the seeders' })
  declare seed: boolean

  async run() {
    if (!(await this.database()) || !(await this.hasConsent())) {
      return
    }

    const args = [...this.sharedArgs(), '--force']
    if (!(await this.execute('mongo:wipe', args))) {
      return
    }

    if (this.disableLocks) {
      args.push('--disable-locks')
    }
    if (!(await this.execute('mongo:migrate', args))) {
      return
    }
    if (this.seed) {
      await this.execute('mongo:seed', this.sharedArgs())
    }
  }
}
