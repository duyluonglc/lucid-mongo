import type { ApplicationService } from '@adonisjs/core/types'

import { MongoDatabase } from '../src/database/main.ts'
import type { MongoConfig } from '../src/types/database.ts'
import type { MongoEventsList } from '../src/types/events.ts'

declare module '@adonisjs/core/types' {
  export interface ContainerBindings {
    'mongo.db': MongoDatabase
  }

  export interface EventsList extends MongoEventsList {}
}

export default class MongodbProvider {
  #database?: MongoDatabase

  constructor(protected app: ApplicationService) {}

  /**
   * Bindings are named differently from the ones of Lucid, because an
   * application may use both packages.
   */
  register() {
    this.app.container.singleton(MongoDatabase, async (resolver) => {
      const emitter = await resolver.make('emitter')
      this.#database = new MongoDatabase(this.app.config.get<MongoConfig>('mongodb'), emitter)
      return this.#database
    })

    this.app.container.alias('mongo.db', MongoDatabase)
  }

  /**
   * Only closes what has been used during the lifetime of the application
   */
  async shutdown() {
    await this.#database?.close()
  }
}
