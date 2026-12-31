import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import { HttpContextFactory } from '@adonisjs/core/factories/http'
import { defineConfig, SessionCollection } from '@adonisjs/session'
import SessionMiddleware from '@adonisjs/session/session_middleware'

import { createApp } from './app.ts'
import { createTestDatabase } from '../helpers.ts'
import { mongoSessionStore, MongoSessionStore } from '../../src/stores/session.ts'

function setup(context: Parameters<typeof createTestDatabase>[0], age: string | number = '2h') {
  const { mongo, queries } = createTestDatabase(context)
  const connection = mongo.connection()

  return {
    mongo,
    queries,
    createStore: () => new MongoSessionStore(connection, age),
    sessions: connection.collection<{ _id: string; data: string; expires_at: Date }>('sessions'),
  }
}

function expire(sessions: ReturnType<typeof setup>['sessions'], _id: string) {
  return sessions.updateOne({ _id }, { $set: { expires_at: new Date(Date.now() - 1000) } })
}

/**
 * Request sending back the cookies of a previous response
 */
function request(previous?: HttpContext) {
  const ctx = new HttpContextFactory().create()
  if (previous) {
    const cookies = [previous.response.getHeader('set-cookie')].flat() as string[]
    ctx.request.request.headers.cookie = cookies.map((cookie) => cookie.split(';')[0]).join('; ')
  }

  return ctx
}

test.group('Session store', () => {
  test('write, read and destroy a session', async ({ assert, cleanup }) => {
    const { createStore, sessions } = setup({ cleanup })

    assert.isNull(await createStore().read('a'))
    await createStore().write('a', { name: 'virk', nested: { count: 1 } })
    assert.deepEqual(await createStore().read('a'), { name: 'virk', nested: { count: 1 } })

    const document = await sessions.findOne({ _id: 'a' })
    assert.isString(document!.data)
    assert.instanceOf(document!.expires_at, Date)

    await createStore().destroy('a')
    assert.isNull(await createStore().read('a'))
  })

  test('use the age of the session config', async ({ assert, cleanup }) => {
    const { createStore, sessions } = setup({ cleanup }, 60)

    await createStore().write('a', { n: 1 })
    const expiresAt = async () => (await sessions.findOne({ _id: 'a' }))!.expires_at.getTime()
    assert.closeTo(await expiresAt(), Date.now() + 60_000, 5000)

    await sessions.updateOne({ _id: 'a' }, { $set: { expires_at: new Date(Date.now() + 1000) } })
    await createStore().touch('a')
    assert.closeTo(await expiresAt(), Date.now() + 60_000, 5000)
  })

  test('never return an expired session', async ({ assert, cleanup }) => {
    const { createStore, sessions } = setup({ cleanup })
    const store = createStore()
    await store.tag('a', 1)
    await store.write('a', { n: 1 })
    await expire(sessions, 'a')

    assert.deepEqual(await createStore().tagged(1), [])
    await createStore().touch('a')
    assert.isNull(await createStore().read('a'))
    assert.isNull(await sessions.findOne({ _id: 'a' }))
  })

  test('do not bring back a session destroyed by another request', async ({ assert, cleanup }) => {
    const { createStore } = setup({ cleanup })
    await createStore().write('a', { n: 1 })

    const store = createStore()
    await store.read('a')
    await createStore().destroy('a')
    await store.write('a', { n: 2 })

    assert.isNull(await createStore().read('a'))
  })

  test('keep the user id of a tagged session', async ({ assert, cleanup }) => {
    const { createStore } = setup({ cleanup })

    const store = createStore()
    await store.tag('new', 'user_1')
    await store.write('new', { n: 1 })

    await createStore().write('existing', { n: 1 })
    await createStore().tag('existing', 'user_1')
    await createStore().write('existing', { n: 2 })

    const tagged = await createStore().tagged('user_1')
    assert.sameDeepMembers(tagged, [
      { id: 'new', data: { n: 1 } },
      { id: 'existing', data: { n: 2 } },
    ])

    await createStore().untag('new', 'user_1')
    assert.lengthOf(await createStore().tagged('user_1'), 1)
  })

  test('handle ids as data', async ({ assert, cleanup }) => {
    const { createStore } = setup({ cleanup })
    await createStore().write('a', { n: 1 })
    const operator = { $ne: null } as unknown as string

    assert.isNull(await createStore().read(operator))
    await createStore().destroy(operator)
    assert.deepEqual(await createStore().read('a'), { n: 1 })
  })

  test('create the indexes once', async ({ assert, cleanup }) => {
    const { createStore, sessions, queries } = setup({ cleanup })

    await createStore().write('a', { n: 1 })
    await createStore().write('b', { n: 1 })
    await createStore().write('a', { n: 2 })

    assert.lengthOf(
      queries.filter((query) => query.operation === 'createIndex'),
      2
    )
    const indexes = await sessions.indexes()
    const ttl = indexes.find((index) => index.key.expires_at)
    assert.equal(ttl!.expireAfterSeconds, 0)
  })

  test('work with the session middleware and the session collection', async ({
    assert,
    cleanup,
  }) => {
    const sessionConfig = defineConfig({
      store: 'mongodb',
      age: '1h',
      stores: { mongodb: mongoSessionStore({ collection: 'web_sessions' }) },
    })
    const { app, mongo } = await createApp(
      { cleanup },
      () => import('@adonisjs/session/session_provider'),
      { session: sessionConfig }
    )
    const middleware = await app.container.make(SessionMiddleware)

    const first = request()
    await middleware.handle(first, async () => {
      first.session.put('cart', 'book')
      await first.session.tag('7')
    })
    assert.equal(await mongo.collection('web_sessions').countDocuments({ user_id: '7' }), 1)

    const second = request(first)
    await middleware.handle(second, async () => {
      assert.equal(second.session.get('cart'), 'book')
      second.session.put('count', 2)
    })

    const collection = await app.container.make(SessionCollection)
    assert.isTrue(collection.supportsTagging())
    const [session] = await collection.tagged('7')
    assert.equal(session.data.count, 2)

    await collection.destroy(session.id)
    assert.deepEqual(await collection.tagged('7'), [])
  })

  test('encrypt the data', async ({ assert, cleanup }) => {
    const { app, mongo } = await createApp(
      { cleanup },
      () => import('@adonisjs/session/session_provider'),
      {
        session: defineConfig({
          store: 'mongodb',
          stores: { mongodb: mongoSessionStore({ encrypt: true }) },
        }),
      }
    )
    const collection = await app.container.make(SessionCollection)
    const middleware = await app.container.make(SessionMiddleware)

    const ctx = request()
    await middleware.handle(ctx, async () => {
      ctx.session.put('secret', 'value')
    })

    const document = await mongo.collection<{ _id: string; data: string }>('sessions').findOne({})
    assert.notInclude(document!.data, 'value')
    assert.deepEqual(await collection.get(document!._id), { secret: 'value' })
  })
})
