import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'
import { wipeDatabase } from '../src/migration/database_cleaner.ts'

export default class MongoWipe extends MongoCommand {
  static commandName = 'mongo:wipe'
  static description = 'Drop all the collections and views of the MongoDB database'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Explicitly force the command to run in production' })
  declare force: boolean

  async run() {
    const db = await this.database()
    if (!db || !(await this.hasConsent())) {
      return
    }

    const collections = await wipeDatabase(db.connection(this.connection).queryClient)
    this.logger.success(`Dropped ${collections.length} collection(s)`)
  }
}
