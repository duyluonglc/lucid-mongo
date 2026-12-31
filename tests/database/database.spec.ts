import { EventEmitter } from 'node:events'
import { test } from '@japa/runner'
import { ObjectId } from 'mongodb'

import { defineConfig } from '../../src/define_config.ts'
import { MongoCheck } from '../../src/health/main.ts'
import { MongoDatabase } from '../../src/database/main.ts'
import { createEmitter, MONGO_URL, UNREACHABLE_URL } from '../helpers.ts'

function createDatabase() {
  const config = defineConfig({
    connection: 'primary',
    connections: {
      primary: { url: MONGO_URL },
      other: { url: MONGO_URL, database: 'lucid_mongo_other' },
      unreachable: { url: UNREACHABLE_URL, options: { serverSelectionTimeoutMS: 200 } },
    },
  })

  return new MongoDatabase(config, createEmitter().emitter)
}

test.group('MongoDatabase', () => {
  test('reuse connections', ({ assert }) => {
    const mongo = createDatabase()
    assert.strictEqual(mongo.connection(), mongo.connection('primary'))
    assert.notStrictEqual(mongo.connection(), mongo.connection('other'))
  })

  test('fail for unknown connection {$self}')
    .with(['missing', 'constructor'])
    .run(({ assert }, name) => {
      assert.throws(
        () => createDatabase().connection(name),
        `Unknown MongoDB connection "${name}". Make sure it is defined inside the "config/mongodb.ts" file`
      )
    })

  test('fail when the config file is missing', ({ assert }) => {
    assert.throws(
      () => new MongoDatabase(undefined as any, createEmitter().emitter),
      /Invalid MongoDB config/
    )
  })

  test('write and read documents', async ({ assert, cleanup }) => {
    const mongo = createDatabase()
    const users = mongo.collection<{ email: string }>(`users_${new ObjectId()}`)
    cleanup(async () => {
      await users.drop()
      await mongo.close()
    })

    const { insertedId } = await users.insertOne({ email: 'foo@example.com' })
    assert.deepEqual(await users.findOne({ _id: insertedId }), {
      _id: insertedId,
      email: 'foo@example.com',
    })
  })

  test('work without an emitter', async ({ assert, cleanup }) => {
    const lines: string[] = []
    const { log } = console
    console.log = (line) => lines.push(line)
    cleanup(() => {
      console.log = log
    })

    for (const prettyPrintDebugQueries of [true, false]) {
      const mongo = new MongoDatabase({
        connection: 'primary',
        prettyPrintDebugQueries,
        connections: { primary: { url: MONGO_URL, debug: true } },
      })
      cleanup(() => mongo.close())
      await mongo.from('missing')
    }

    assert.lengthOf(lines, 1)
    assert.match(lines[0], /^\[primary\] missing\./)
  })

  test('accept the emitter of Node.js', async ({ assert, cleanup }) => {
    const emitter = new EventEmitter()
    const collections: string[] = []
    emitter.on('mongo:query', (query) => collections.push(query.collection))

    const mongo = new MongoDatabase(
      { connection: 'primary', connections: { primary: { url: MONGO_URL, debug: true } } },
      emitter
    )
    cleanup(() => mongo.close())
    await mongo.from('missing')

    assert.deepEqual(collections, ['missing'])
  })

  test('run on a server that supports transactions', async ({ assert, cleanup }) => {
    const mongo = createDatabase()
    cleanup(() => mongo.close())

    const { setName } = await mongo.connection().db.command({ hello: 1 })
    assert.equal(setName, 'rs0')
  })

  test('reject unknown default connection in types', () => {
    defineConfig({
      // @ts-expect-error
      connection: 'missing',
      connections: { primary: { url: MONGO_URL } },
    })
  })
})

test.group('MongoCheck', () => {
  test('report a reachable server', async ({ assert, cleanup }) => {
    const mongo = createDatabase()
    cleanup(() => mongo.close())

    const result = await new MongoCheck(mongo.connection()).run()
    assert.equal(result.status, 'ok')
    assert.deepEqual(result.meta, { connection: { name: 'primary' } })
  })

  test('report an unreachable server', async ({ assert, cleanup }) => {
    const mongo = createDatabase()
    cleanup(() => mongo.close())

    const result = await new MongoCheck(mongo.connection('unreachable')).run()
    assert.equal(result.status, 'error')
    assert.match(result.message, /ECONNREFUSED/)
  })
})
