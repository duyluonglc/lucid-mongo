import { test } from '@japa/runner'

import { Connection } from '../../src/connection/index.ts'
import { createEmitter, MONGO_URL, UNREACHABLE_URL } from '../helpers.ts'

test.group('Connection | database name', () => {
  test('read "{expected}" from {url}')
    .with([
      { url: 'mongodb://localhost:27017/app', expected: 'app' },
      { url: 'mongodb://a:1,b:2/app?replicaSet=rs0', expected: 'app' },
      { url: 'mongodb+srv://user:p%2Fss@cluster.example.com/my%20app', expected: 'my app' },
    ])
    .run(({ assert }, { url, expected }) => {
      const { emitter } = createEmitter()
      assert.equal(new Connection('primary', { url }, emitter).databaseName, expected)
    })

  test('prefer the "database" property', ({ assert }) => {
    const { emitter } = createEmitter()
    const config = { url: 'mongodb://localhost/app', database: 'other' }
    assert.equal(new Connection('primary', config, emitter).databaseName, 'other')
  })

  test('fail when there is no database name in {$self}')
    .with(['mongodb://localhost', 'mongodb://localhost/', 'mongodb://localhost/?tls=true'])
    .run(({ assert }, url) => {
      const { emitter } = createEmitter()
      assert.throws(
        () => new Connection('primary', { url }, emitter),
        /Missing database name for the MongoDB connection "primary"/
      )
    })

  test('fail when the url is missing', ({ assert }) => {
    const { emitter } = createEmitter()
    assert.throws(
      () => new Connection('primary', { url: '' }, emitter),
      'Invalid MongoDB config. Missing "url" for the connection "primary"'
    )
  })
})

test.group('Connection | lifecycle', () => {
  test('connect on first operation and reconnect after close', async ({ assert, cleanup }) => {
    const { emitter, events } = createEmitter()
    const connection = new Connection('primary', { url: MONGO_URL }, emitter)
    cleanup(() => connection.close())

    assert.deepEqual(events, [])
    await connection.db.command({ ping: 1 })
    assert.deepEqual(events, ['mongo:connection:connect'])

    await connection.close()
    assert.deepEqual(events, ['mongo:connection:connect', 'mongo:connection:disconnect'])

    await connection.db.command({ ping: 1 })
    assert.lengthOf(events, 3)
  })

  test('do nothing when closing an unused connection', async ({ assert }) => {
    const { emitter, events } = createEmitter()
    await new Connection('primary', { url: MONGO_URL }, emitter).close()
    assert.deepEqual(events, [])
  })

  test('emit an error event when the server is unreachable', async ({ assert, cleanup }) => {
    const { emitter, events } = createEmitter()
    const options = { serverSelectionTimeoutMS: 200 }
    const connection = new Connection('primary', { url: UNREACHABLE_URL, options }, emitter)
    cleanup(() => connection.close())

    await assert.rejects(() => connection.connect(), /ECONNREFUSED/)
    assert.deepEqual(events, ['mongo:connection:error'])
  })
})
