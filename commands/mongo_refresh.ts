import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'

export default class MongoRefresh extends MongoCommand {
  static commandName = 'mongo:refresh'
  static description = 'Rollback the MongoDB migrations, and run them again'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Explicitly force the command to run in production' })
  declare force: boolean

  @flags.boolean({ description: 'Disable the lock that prevents concurrent migrations' })
  declare disableLocks: boolean

  @flags.number({ description: 'Only refresh this number of migrations, the latest first' })
  declare step: number

  @flags.boolean({ description: 'Run the seeders' })
  declare seed: boolean

  async run() {
    if (!(await this.database()) || !(await this.hasConsent())) {
      return
    }

    const args = [...this.sharedArgs(), '--force']
    if (this.disableLocks) {
      args.push('--disable-locks')
    }
    const step = this.step ? [`--step=${this.step}`] : []

    if (!(await this.execute('mongo:rollback', [...args, '--batch=0', ...step]))) {
      return
    }
    if (!(await this.execute('mongo:migrate', args))) {
      return
    }
    if (this.seed) {
      await this.execute('mongo:seed', this.sharedArgs())
    }
  }
}
