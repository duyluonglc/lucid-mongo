import app from '@adonisjs/core/services/app'

import { MongoDatabase } from '../src/database/main.ts'

let mongo: MongoDatabase

/**
 * Singleton instance of the MongoDatabase class from the container
 */
await app.booted(async () => {
  mongo = await app.container.make(MongoDatabase)
})

export { mongo as default }
