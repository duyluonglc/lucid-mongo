import { test } from '@japa/runner'
import type { ObjectId } from 'mongodb'
import { setTimeout as wait } from 'node:timers/promises'

import { createTestDatabase, withoutId } from '../helpers.ts'
import { SchemaBuilder } from '../../src/schema/schema_builder.ts'
import { BaseModel, beforeCreate, column } from '../../src/orm/main.ts'

async function majorVersion() {
  const cleanups: (() => Promise<void>)[] = []
  const { mongo } = createTestDatabase({ cleanup: (callback: any) => void cleanups.push(callback) })
  const [major] = await mongo.connection().serverVersion()
  for (const cleanup of cleanups) {
    await cleanup()
  }
  return major
}

test.group('Bulk', () => {
  test('use the names of the model', async ({ assert, cleanup }) => {
    const { mongo, queries } = createTestDatabase({ cleanup })
    class User extends BaseModel {
      static hooks = 0

      @column({ isPrimary: true })
      declare id: ObjectId

      @column()
      declare fullName: string

      @column({ default: 0 })
      declare loginCount: number

      @column.dateTime({ autoCreate: true })
      declare createdAt: any

      @beforeCreate()
      static onCreate() {
        this.hooks++
      }
    }
    User.useDatabase(mongo)

    const result = await User.bulk((bulk) =>
      bulk
        .insert({ fullName: 'A' })
        .insert({ fullName: 'B' })
        .updateOne({ fullName: 'A' }, (update) => update.increment('loginCount', 2))
        .updateOne({ fullName: 'C' }, { loginCount: 9 }, { upsert: true })
        .updateMany((query) => query.where('loginCount', '>', 1), { fullName: 'Z' })
        .deleteOne({ fullName: 'B' })
    )

    assert.lengthOf(queries, 1)
    assert.equal(result.insertedCount, 2)
    assert.equal(result.upsertedCount, 1)
    assert.equal(result.deletedCount, 1)
    assert.equal(User.hooks, 0)

    const users = await User.query().orderBy('loginCount')
    assert.deepEqual(
      users.map(({ fullName, loginCount }) => [fullName, loginCount]),
      [
        ['Z', 2],
        ['Z', 9],
      ]
    )
    assert.exists(users[0].createdAt)
  })

  test('compare values as data', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.from('users').insertMany([{ name: 'A' }, { name: 'B' }])
    const result = await mongo
      .from('users')
      .bulk((bulk) => bulk.deleteMany({ name: { $ne: null } }))
    assert.equal(result.deletedCount, 0)
  })
})

test.group('Tail', () => {
  test('wait for new documents', async ({ assert, cleanup }) => {
    const { mongo, queries } = createTestDatabase({ cleanup })
    await new SchemaBuilder(mongo.connection().queryClient)
      .createCollection('logs', (collection) => void collection.capped({ size: 10_000 }))
      .run()
    await mongo.from('logs').insertMany([{ n: 1 }, { n: 2, skip: true }])

    const controller = new AbortController()
    const received: number[] = []
    setTimeout(() => void mongo.from('logs').insert({ n: 3 }), 100)

    for await (const log of mongo.from('logs').whereFieldMissing('skip').tail(controller)) {
      received.push(log.n)
      if (received.length === 2) {
        setTimeout(() => controller.abort(), 50)
      }
    }

    assert.deepEqual(received, [1, 3])
    assert.isTrue(queries.some(({ command }) => command.options?.tailable))
  })

  test('reject sorting', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await assert.rejects(
      () => mongo.from('logs').orderBy('n').tail().next(),
      /"tail" does not support sorting/
    )
  })
})

test.group('Distance', () => {
  test('return the distance', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.collection('places').createIndex({ location: '2dsphere' })
    await mongo.from('places').insertMany([
      { name: 'here', location: { type: 'Point', coordinates: [105.8, 21] } },
      { name: 'there', location: { type: 'Point', coordinates: [105.8, 21.01] } },
    ])

    const query = () => mongo.from('places').whereNear('location', [105.8, 21]).selectDistance()
    const places = await query()
    assert.equal(places[0].distance, 0)
    assert.closeTo(places[1].distance, 1113, 5)
    assert.deepEqual(
      (await query().select('name').orderBy('distance', 'desc')).map((place) => place.name),
      ['there', 'here']
    )
    assert.equal(await query().count(), 2)
  })
})

test.group('Sessions', () => {
  test('execute the queries with the session', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const count = await mongo.withSession(async (client) => {
      assert.exists(client.session)
      assert.isFalse(client.isTransaction)
      await client.from('users').insert({ name: 'A' })
      return client.from('users').count()
    })
    assert.equal(count, 1)
  })

  test('read a snapshot', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.from('users').insert({ name: 'A' })
    await wait(50)

    await mongo.withSession(
      async (client) => {
        assert.lengthOf(await client.from('users'), 1)
        await mongo.from('users').insert({ name: 'B' })
        assert.lengthOf(await client.from('users'), 1)
      },
      { snapshot: true }
    )
    assert.lengthOf(await mongo.from('users'), 2)
  }).skip(async () => (await majorVersion()) < 5, 'Needs MongoDB 5')
})

test.group('Views', () => {
  test('create a view with a pipeline', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.from('users').insertMany([
      { name: 'A', active: true },
      { name: 'B', active: false },
    ])

    const schema = new SchemaBuilder(mongo.connection().queryClient)
    await schema
      .createView('active_users', 'users', (pipeline) =>
        pipeline.match((query) => query.where('active', true)).project({ name: 1 })
      )
      .run()
    assert.deepEqual(withoutId(await mongo.from('active_users')), [{ name: 'A' }])

    await schema.dropView('active_users').run()
    assert.isFalse(await schema.hasCollection('active_users'))
  })
})

test.group('Watch', () => {
  test('receive the changes of the whole database', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const stream = mongo.watch()
    await stream.tryNext()
    await mongo.from('users').insert({ name: 'A' })
    await mongo.from('posts').insert({ title: 'B' })

    const collections: string[] = []
    while (collections.length < 2) {
      const change: any = await stream.next()
      if (change.operationType === 'insert') {
        collections.push(change.ns.coll)
      }
    }
    await stream.close()
    assert.deepEqual(collections, ['users', 'posts'])
  })
})
