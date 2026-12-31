import type { ApplicationService } from '@adonisjs/core/types'

import { MongoDatabase, prettyPrint } from '../src/database/main.ts'
import { BaseModel } from '../src/orm/base_model.ts'
import { registerTestUtils } from '../src/integrations/test_utils.ts'
import type { MongoConfig } from '../src/types/database.ts'
import type { MongoEventsList } from '../src/types/events.ts'

/**
 * Applications get the types of the validation rules and of "testUtils.mongo"
 * from the provider
 */
export type * from '../src/types/vine.ts'
export type { MongoTestUtils } from '../src/integrations/test_utils.ts'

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
      const config = this.app.config.get<MongoConfig>('mongodb')
      this.#database = new MongoDatabase(config, emitter)

      if (config.prettyPrintDebugQueries) {
        emitter.on('mongo:query', prettyPrint)
      }
      return this.#database
    })

    this.app.container.alias('mongo.db', MongoDatabase)
  }

  async boot() {
    const mongo = await this.app.container.make(MongoDatabase)
    BaseModel.useDatabase(mongo)
    registerTestUtils(this.app)

    /**
     * Imported when needed, since these packages are optional
     */
    if (this.app.getEnvironment() === 'repl') {
      const { defineReplBindings } = await import('../src/integrations/repl.ts')
      defineReplBindings(this.app, await this.app.container.make('repl'))
    }
    if (this.app.usingVineJS) {
      const { defineValidationRules } = await import('../src/integrations/vine.ts')
      defineValidationRules(mongo)
    }
  }

  /**
   * Only closes what has been used during the lifetime of the application
   */
  async shutdown() {
    await this.#database?.close()
  }
}
