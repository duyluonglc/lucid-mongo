import { test } from '@japa/runner'
import { defineConfig, errors } from '@adonisjs/limiter'

import { createApp } from './app.ts'
import { createTestDatabase } from '../helpers.ts'
import { mongoLimiterStore, MongoLimiterStore } from '../../src/stores/limiter.ts'

function setup(context: Parameters<typeof createTestDatabase>[0]) {
  const { mongo, queries } = createTestDatabase(context)
  const createStore = (options: Partial<ConstructorParameters<typeof MongoLimiterStore>[1]> = {}) =>
    new MongoLimiterStore(mongo.connection(), { requests: 5, duration: '1 min', ...options })

  return { mongo, queries, createStore }
}

test.group('Limiter store', () => {
  test('consume the requests', async ({ assert, cleanup }) => {
    const { createStore } = setup({ cleanup })
    const limiter = createStore({ requests: 2 })

    assert.isNull(await limiter.get('a'))
    assert.include(await limiter.consume('a'), { consumed: 1, remaining: 1, limit: 2 })
    assert.include(await limiter.consume('a'), { consumed: 2, remaining: 0 })
    await assert.rejects(() => limiter.consume('a'), errors.E_TOO_MANY_REQUESTS as any)
    assert.isAbove((await limiter.get('a'))!.availableIn, 50)

    assert.isTrue(await limiter.delete('a'))
    assert.include(await limiter.consume('a'), { consumed: 1 })
  })

  test('increment, decrement, set and block', async ({ assert, cleanup }) => {
    const { createStore } = setup({ cleanup })
    const limiter = createStore()

    assert.include(await limiter.increment('a', 3), { consumed: 3 })
    assert.include(await limiter.decrement('a'), { consumed: 2 })
    assert.include(await limiter.set('a', 4), { consumed: 4, remaining: 1 })
    await limiter.block('a', '2 mins')
    assert.isAbove((await limiter.get('a'))!.availableIn, 100)
    await assert.rejects(() => limiter.consume('a'), errors.E_TOO_MANY_REQUESTS as any)
  })

  test('start again once expired', async ({ assert, cleanup }) => {
    const { createStore, mongo } = setup({ cleanup })
    const limiter = createStore()
    await limiter.increment('a', 5)
    await mongo.collection('rate_limits').updateMany({}, { $set: { expire: new Date(0) } })

    assert.isNull(await limiter.get('a'))
    assert.include(await limiter.consume('a'), { consumed: 1 })
  })

  test('count parallel requests', async ({ assert, cleanup }) => {
    const { createStore, mongo } = setup({ cleanup })
    const limiter = createStore({ requests: 10 })

    const results = await Promise.allSettled(Array.from({ length: 50 }, () => limiter.consume('a')))
    assert.lengthOf(
      results.filter((result) => result.status === 'fulfilled'),
      10
    )
    assert.equal((await limiter.get('a'))!.consumed, 50)
    assert.equal(await mongo.collection('rate_limits').countDocuments(), 1)

    /**
     * Parallel requests on an expired key
     */
    await mongo.collection('rate_limits').updateMany({}, { $set: { expire: new Date(0) } })
    await Promise.all(Array.from({ length: 30 }, () => limiter.increment('a')))
    assert.equal((await limiter.get('a'))!.consumed, 30)
  })

  test('only clear the keys of the store', async ({ assert, cleanup }) => {
    const { createStore } = setup({ cleanup })
    const api = createStore({ keyPrefix: 'api.*' })
    const other = createStore({ keyPrefix: 'apiXX' })
    await api.increment('a')
    await other.increment('a')

    await api.clear()
    assert.isNull(await api.get('a'))
    assert.isNotNull(await other.get('a'))
  })

  test('handle keys as data', async ({ assert, cleanup }) => {
    const { createStore } = setup({ cleanup })
    const limiter = createStore({ keyPrefix: '' })
    await limiter.increment('a')
    const operator = { $ne: null } as unknown as string

    assert.isNull(await limiter.get(operator))
    assert.isFalse(await limiter.delete(operator))
    assert.isNotNull(await limiter.get('a'))
  })

  test('report the queries and create the indexes once', async ({ assert, cleanup }) => {
    const { createStore, queries, mongo } = setup({ cleanup })
    await createStore().consume('a')
    await createStore().consume('b')

    assert.deepEqual(
      queries.map((query) => query.operation),
      ['createIndex', 'createIndex', 'findOneAndUpdate', 'findOneAndUpdate']
    )
    const indexes = await mongo.collection('rate_limits').indexes()
    assert.equal(indexes.find((index) => index.key.expire)!.expireAfterSeconds, 0)
    assert.isTrue(indexes.find((index) => index.key.key)!.unique)
  })

  test('work with the limiter manager', async ({ assert, cleanup }) => {
    const limiterConfig = defineConfig({
      default: 'mongodb',
      stores: { mongodb: mongoLimiterStore({ collection: 'throttles' }) },
    })
    const { app, mongo } = await createApp(
      { cleanup },
      () => import('@adonisjs/limiter/limiter_provider'),
      { limiter: limiterConfig }
    )
    const manager = await app.container.make('limiter.manager')
    const limiter = manager.use({ requests: 1, duration: '1 min' })

    await limiter.consume('ip')
    await assert.rejects(() => limiter.consume('ip'), errors.E_TOO_MANY_REQUESTS as any)
    assert.equal(await mongo.collection('throttles').countDocuments(), 1)

    await manager.clear()
    assert.equal(await mongo.collection('throttles').countDocuments(), 0)
  })
})
