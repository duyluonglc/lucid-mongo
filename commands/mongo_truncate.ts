import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'
import { truncateDatabase } from '../src/migration/database_cleaner.ts'

export default class MongoTruncate extends MongoCommand {
  static commandName = 'mongo:truncate'
  static description = 'Delete the documents of all the MongoDB collections'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Explicitly force the command to run in production' })
  declare force: boolean

  async run() {
    const db = await this.database()
    if (!db || !(await this.hasConsent())) {
      return
    }

    const collections = await truncateDatabase(db.connection(this.connection).queryClient)
    this.logger.success(`Truncated ${collections.length} collection(s)`)
  }
}
