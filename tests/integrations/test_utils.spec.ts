import { test } from '@japa/runner'
import { ListLoader, BaseCommand } from '@adonisjs/core/ace'
import type { TestContext } from '@japa/runner/core'
import type { ApplicationService } from '@adonisjs/core/types'

import { createApp } from './app.ts'
import { MongoTestUtils, registerTestUtils } from '../../src/integrations/test_utils.ts'

/**
 * Records the calls of the commands executed by the test utils
 */
async function fakeCommands(app: ApplicationService, failing?: string) {
  const calls: string[] = []
  const commands = ['mongo:migrate', 'mongo:reset', 'mongo:seed'].map((name) => {
    class FakeCommand extends BaseCommand {
      static override commandName = name
      declare connection?: string

      override async run() {
        calls.push(this.connection ? `${name}:${this.connection}` : name)
        if (name === failing) {
          this.exitCode = 1
        }
      }
    }
    FakeCommand.defineFlag('connection', { type: 'string' })
    return FakeCommand
  })

  const ace = await app.container.make('ace')
  ace.addLoader(new ListLoader(commands))
  await ace.boot()

  return calls
}

async function names(utils: { mongo: Awaited<ReturnType<typeof createApp>>['mongo'] }) {
  const collections = await utils.mongo.connection().db.listCollections().toArray()
  return collections
    .map(({ name }) => name)
    .filter((name) => !name.startsWith('system.'))
    .sort()
}

async function seed({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const { app, mongo } = await createApp({ cleanup })
  await mongo.collection('users').createIndex({ email: 1 })
  await mongo.collection('users').insertOne({ email: 'a' })
  await mongo.collection('adonis_schema').insertOne({ name: 'first' })
  await mongo.collection('adonis_schema_lock').insertOne({ owner: 'me' })
  await mongo.connection().db.createCollection('emails', {
    viewOn: 'users',
    pipeline: [{ $project: { email: 1 } }],
  })

  return { app, mongo }
}

test.group('Test utils', () => {
  test('run the migrations, then truncate', async ({ assert, cleanup }) => {
    const { app, mongo } = await seed({ cleanup })
    const calls = await fakeCommands(app)

    const truncate = await new MongoTestUtils(app).truncate()
    assert.deepEqual(calls, ['mongo:migrate'])
    assert.equal(await mongo.from('users').count(), 1)

    await truncate()
    assert.equal(await mongo.from('users').count(), 0)
    assert.equal(await mongo.from('adonis_schema').count(), 1)
    assert.equal(await mongo.from('adonis_schema_lock').count(), 1)
    assert.lengthOf(await mongo.collection('users').indexes(), 2)
  })

  test('wipe the database', async ({ assert, cleanup }) => {
    const { app, mongo } = await seed({ cleanup })
    await new MongoTestUtils(app).wipe()
    assert.deepEqual(await names({ mongo }), [])
  })

  test('migrate, reset and seed with the commands', async ({ assert, cleanup }) => {
    const { app } = await createApp({ cleanup })
    const calls = await fakeCommands(app)

    const reset = await new MongoTestUtils(app, 'primary').migrate()
    await new MongoTestUtils(app).seed()
    await reset()

    assert.deepEqual(calls, ['mongo:migrate:primary', 'mongo:seed', 'mongo:reset:primary'])
  })

  test('fail when a command fails', async ({ assert, cleanup }) => {
    const { app } = await createApp({ cleanup })
    await fakeCommands(app, 'mongo:seed')
    await assert.rejects(() => new MongoTestUtils(app).seed(), '"mongo:seed" failed')
  })

  test('add the "mongo" macro to the test utils', async ({ assert, cleanup }) => {
    const { app } = await createApp({ cleanup })
    registerTestUtils(app)

    const testUtils = await app.container.make('testUtils')
    assert.instanceOf(testUtils.mongo(), MongoTestUtils)
    assert.instanceOf(testUtils.mongo('primary'), MongoTestUtils)
  })
})
