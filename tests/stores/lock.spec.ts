import { test } from '@japa/runner'
import { defineConfig, errors } from '@adonisjs/lock'
import { registerStoreTestSuite } from '@verrou/core/test_suite'

import { createApp } from './app.ts'
import { createTestDatabase } from '../helpers.ts'
import { mongoLockStore, MongoLockStore } from '../../src/stores/lock.ts'

function setup(context: Parameters<typeof createTestDatabase>[0]) {
  const { mongo } = createTestDatabase(context)

  return { mongo, store: new MongoLockStore(mongo.connection()) }
}

test.group('Lock store | verrou suite', (group) => {
  let mongo: ReturnType<typeof createTestDatabase>['mongo']

  group.each.setup(() => {
    const cleanups: (() => unknown)[] = []
    mongo = createTestDatabase({
      cleanup: (callback) => void cleanups.push(callback as () => unknown),
    }).mongo

    return async () => {
      for (const callback of cleanups) {
        await callback()
      }
    }
  })

  registerStoreTestSuite({ test, createStore: () => new MongoLockStore(mongo.connection()) })
})

test.group('Lock store', () => {
  test('give a lock to a single owner', async ({ assert, cleanup }) => {
    const { store, mongo } = setup({ cleanup })

    for (const key of ['free', 'expired']) {
      if (key === 'expired') {
        await store.save(key, 'old', 1000)
        await mongo.collection('locks').updateMany({}, { $set: { expires_at: new Date(0) } })
      }

      const results = await Promise.all(
        Array.from({ length: 40 }, (_, index) => store.save(key, `owner_${index}`, 10_000))
      )
      assert.lengthOf(results.filter(Boolean), 1)
    }
  })

  test('only let the owner release and extend', async ({ assert, cleanup }) => {
    const { store } = setup({ cleanup })
    await store.save('a', 'me', null)

    await assert.rejects(() => store.delete('a', 'other'), errors.E_LOCK_NOT_OWNED as any)
    await assert.rejects(() => store.extend('a', 'other', 100), errors.E_LOCK_NOT_OWNED as any)
    assert.isTrue(await store.exists('a'))

    await store.delete('a', 'me')
    assert.isFalse(await store.exists('a'))
  })

  test('treat an expired lock as missing', async ({ assert, cleanup }) => {
    const { store, mongo } = setup({ cleanup })
    await store.save('a', 'me', 1000)
    await mongo.collection('locks').updateMany({}, { $set: { expires_at: new Date(0) } })

    assert.isFalse(await store.exists('a'))
    await assert.rejects(() => store.extend('a', 'me', 100), errors.E_LOCK_NOT_OWNED as any)
    await assert.rejects(() => store.delete('a', 'me'), errors.E_LOCK_NOT_OWNED as any)
  })

  test('handle keys and owners as data', async ({ assert, cleanup }) => {
    const { store } = setup({ cleanup })
    await store.save('a', 'me', null)
    const operator = { $ne: null } as unknown as string

    assert.isFalse(await store.exists(operator))
    await assert.rejects(() => store.delete('a', operator), errors.E_LOCK_NOT_OWNED as any)
    await store.forceDelete(operator)
    assert.isTrue(await store.exists('a'))
  })

  test('work with the lock manager', async ({ assert, cleanup }) => {
    const lockConfig = defineConfig({
      default: 'mongodb',
      stores: { mongodb: mongoLockStore({ collection: 'mutexes' }) },
    })
    const { app, mongo } = await createApp(
      { cleanup },
      () => import('@adonisjs/lock/lock_provider'),
      { lock: lockConfig }
    )
    const manager = await app.container.make('lock.manager')

    const [executed, count] = await manager.createLock('report').run(async () => {
      assert.isFalse(await manager.createLock('report').acquireImmediately())
      return mongo.collection('mutexes').countDocuments()
    })

    assert.isTrue(executed)
    assert.equal(count, 1)
    assert.equal(await mongo.collection('mutexes').countDocuments(), 0)
  })
})
