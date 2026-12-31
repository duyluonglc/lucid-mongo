/*
 * Adapted from @adonisjs/lucid by Harminder Virk, MIT license
 */

import type { Repl } from '@adonisjs/core/repl'
import type { ApplicationService } from '@adonisjs/core/types'

import { MongoDatabase } from '../database/main.ts'

function setupReplState(repl: any, key: string, value: unknown) {
  repl.server.context[key] = value
  repl.notify(
    `Loaded ${key} module. You can access it using the "${repl.colors.underline(key)}" variable`
  )
}

/**
 * The names differ from the ones of Lucid, since both can be installed
 */
export function defineReplBindings(app: ApplicationService, repl: Repl) {
  repl.addMethod(
    'loadMongoModels',
    async (instance) => {
      const modelsPath = app.modelsPath()
      console.log(
        instance.colors.dim(`recursively reading models from "${app.relativePath(modelsPath)}"`)
      )

      const { fsImportAll } = await import('@poppinss/utils/fs')
      setupReplState(instance, 'mongoModels', await fsImportAll(modelsPath))
    },
    { description: 'Recursively load models to the "mongoModels" property' }
  )

  repl.addMethod(
    'loadMongo',
    async (instance) => {
      setupReplState(instance, 'mongo', await app.container.make(MongoDatabase))
    },
    { description: 'Load the MongoDB database to the "mongo" property' }
  )
}
