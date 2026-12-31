import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'
import { MigrationRunner } from '../src/migration/runner.ts'

export default class MongoStatus extends MongoCommand {
  static commandName = 'mongo:status'
  static description = 'View the status of the MongoDB migrations'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  async run() {
    const db = await this.database()
    if (!db) {
      return
    }

    const migrator = new MigrationRunner(db, this.app, {
      direction: 'up',
      connectionName: this.connection,
    })

    const table = this.ui.table().head(['Name', 'Status', 'Batch', 'Message'])
    for (const { name, status, batch } of await migrator.getList()) {
      table.row([
        name,
        status === 'migrated' ? 'completed' : status,
        batch === undefined ? 'NA' : String(batch),
        status === 'corrupt' ? 'The migration file is missing on filesystem' : '',
      ])
    }
    table.render()
  }
}
