import { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { ProviderNode } from '@adonisjs/core/types/app'

import { MONGO_URL } from '../helpers.ts'
import { MongoDatabase } from '../../src/database/main.ts'

/**
 * Booted application with the mongodb provider, the provider of a package and
 * its own database
 */
export async function createApp(
  { cleanup }: Pick<TestContext, 'cleanup'>,
  provider: ProviderNode['file'],
  config: Record<string, unknown>
) {
  const app = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: {
        providers: [() => import('../../providers/mongodb_provider.ts'), provider],
      },
      config: {
        ...config,
        mongodb: {
          connection: 'primary',
          connections: {
            primary: { url: MONGO_URL, database: `lucid_mongo_${new ObjectId()}` },
          },
        },
      },
    })
    .create(new URL('./', import.meta.url))
    .createApp('web')

  await app.init()
  await app.boot()
  const mongo = await app.container.make(MongoDatabase)

  cleanup(async () => {
    await mongo.connection().db.dropDatabase()
    await app.terminate()
  })

  return { app, mongo }
}
