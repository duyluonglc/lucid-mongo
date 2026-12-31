import { test } from '@japa/runner'
import { IgnitorFactory } from '@adonisjs/core/factories'

import { MONGO_URL } from './helpers.ts'
import { MongoDatabase } from '../src/database/main.ts'

const BASE_URL = new URL('./tmp/', import.meta.url)

async function createApp() {
  const app = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: { providers: [() => import('../providers/mongodb_provider.ts')] },
      config: {
        mongodb: { connection: 'primary', connections: { primary: { url: MONGO_URL } } },
      },
    })
    .create(BASE_URL)
    .createApp('web')

  await app.init()
  await app.boot()
  return app
}

test.group('Provider', () => {
  test('register the database and close it with the app', async ({ assert }) => {
    const app = await createApp()
    const mongo = await app.container.make('mongo.db')
    assert.instanceOf(mongo, MongoDatabase)
    assert.strictEqual(mongo, await app.container.make(MongoDatabase))

    const events: string[] = []
    const emitter = await app.container.make('emitter')
    emitter.on('mongo:connection:connect', (connection) => void events.push(`+${connection.name}`))
    emitter.on(
      'mongo:connection:disconnect',
      (connection) => void events.push(`-${connection.name}`)
    )

    await mongo.connection().connect()
    await app.terminate()
    assert.deepEqual(events, ['+primary', '-primary'])
  })

  test('terminate an app that never used MongoDB', async () => {
    const app = await createApp()
    await app.terminate()
  })
})
