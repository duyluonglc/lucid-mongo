import { test } from '@japa/runner'
import { defineConfig, drivers, store } from '@adonisjs/cache'
import { registerCacheDriverTestSuite } from 'bentocache/test_suite'

import { createApp } from './app.ts'
import { createTestDatabase } from '../helpers.ts'
import { mongoCacheDriver, MongoCacheDriver } from '../../src/stores/cache.ts'

function setup(context: Parameters<typeof createTestDatabase>[0]) {
  const { mongo, queries } = createTestDatabase(context)
  const driver = new MongoCacheDriver(mongo.connection(), { prefix: 'app' })

  return { mongo, queries, driver }
}

test.group('Cache driver | bentocache suite', (group) => {
  let connection: ReturnType<typeof createTestDatabase>['mongo']
  const cleanups: (() => unknown)[] = []

  group.setup(() => {
    connection = createTestDatabase({
      cleanup: (callback) => void cleanups.push(callback as () => unknown),
    }).mongo

    return async () => {
      for (const callback of cleanups) {
        await callback()
      }
    }
  })

  registerCacheDriverTestSuite({
    test,
    group,
    createDriver: (options) =>
      new MongoCacheDriver(connection.connection(), { prefix: 'test', ...options }),
  })
})

test.group('Cache driver', () => {
  test('never return an expired entry', async ({ assert, cleanup }) => {
    const { driver, mongo } = setup({ cleanup })
    await driver.set('a', '1', 60_000)
    await mongo.collection('cache').updateMany({}, { $set: { expires_at: new Date(0) } })

    assert.isUndefined(await driver.get('a'))
    assert.isFalse(await driver.has('a'))
    assert.isUndefined(await driver.pull('a'))

    await driver.prune()
    assert.equal(await mongo.collection('cache').countDocuments(), 0)
  })

  test('give a value to a single "pull"', async ({ assert, cleanup }) => {
    const { driver } = setup({ cleanup })
    await driver.set('a', '1')

    const values = await Promise.all(Array.from({ length: 30 }, () => driver.pull('a')))
    assert.lengthOf(
      values.filter((value) => value === '1'),
      1
    )
  })

  test('set the same key in parallel', async ({ assert, cleanup }) => {
    const { driver, mongo } = setup({ cleanup })
    await Promise.all(Array.from({ length: 30 }, (_, index) => driver.set('a', `${index}`)))

    assert.equal(await mongo.collection('cache').countDocuments(), 1)
  })

  test('escape the prefix in "clear"', async ({ assert, cleanup }) => {
    const { driver } = setup({ cleanup })
    const special = driver.namespace('a.*(b)')
    await special.set('key', '1')
    await driver.set('aXX(b):key', '2')

    await special.clear()
    assert.isUndefined(await special.get('key'))
    assert.equal(await driver.get('aXX(b):key'), '2')
  })

  test('handle keys as data', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const driver = new MongoCacheDriver(mongo.connection())
    await driver.set('a', '1')
    const operator = { $ne: null } as unknown as string

    assert.isUndefined(await driver.get(operator))
    assert.isUndefined(await driver.pull(operator))
    assert.isFalse(await driver.delete(operator))
    assert.equal(await driver.get('a'), '1')
  })

  test('work as the L2 layer of the cache manager', async ({ assert, cleanup }) => {
    const cacheConfig = defineConfig({
      default: 'mongodb',
      stores: {
        mongodb: store()
          .useL1Layer(drivers.memory())
          .useL2Layer(mongoCacheDriver({ collection: 'entries' })),
      },
    })
    const { app, mongo } = await createApp(
      { cleanup },
      () => import('@adonisjs/cache/cache_provider'),
      { cache: cacheConfig }
    )
    const cache = await app.container.make('cache.manager')

    await cache.set({ key: 'user', value: { name: 'virk' } })
    assert.equal(
      await mongo.collection('entries').countDocuments({ _id: /^bentocache:/ as any }),
      1
    )

    await cache.use().clear()
    assert.equal(await mongo.collection('entries').countDocuments(), 0)

    await cache.namespace('posts').set({ key: 'first', value: 1 })
    assert.equal(await cache.namespace('posts').get({ key: 'first' }), 1)
    await cache.disconnectAll()
    assert.equal(await mongo.collection('entries').countDocuments(), 1)
  })
})
