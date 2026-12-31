import { test } from '@japa/runner'

import { createTestDatabase, MONGO_URL } from '../helpers.ts'
import { MongoDatabase } from '../../src/database/main.ts'
import { truncateDatabase, wipeDatabase } from '../../src/migration/main.ts'

async function seed(mongo: MongoDatabase) {
  const { db } = mongo.connection()
  await db.createCollection('logs', { capped: true, size: 4096 })
  await db.collection('logs').createIndex({ level: 1 }, { unique: true, name: 'by_level' })
  await db.collection('logs').insertOne({ level: 1 })
  await db.collection('users').insertOne({ name: 'An' })
  await db.collection('adonis_schema').insertOne({ name: 'a' })
  await db.createCollection('names', { viewOn: 'users', pipeline: [] })
}

test.group('Database cleaner', () => {
  test('truncate the collections, except the ones of the migrator', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const truncated = await truncateDatabase(mongo.connection().queryClient)
    assert.sameMembers(truncated, ['logs', 'users'])
    assert.equal(await mongo.from('users').count(), 0)
    assert.equal(await mongo.from('logs').count(), 0)
    assert.equal(await mongo.from('adonis_schema').count(), 1)

    const [logs] = await mongo.connection().db.listCollections({ name: 'logs' }).toArray()
    assert.isTrue((logs as any).options.capped)
    const indexes = await mongo.collection('logs').listIndexes().toArray()
    assert.isTrue(indexes.find(({ name }) => name === 'by_level')!.unique)
  })

  test('wipe the collections and views of its database only', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const { mongo: other } = createTestDatabase({ cleanup })
    await seed(mongo)
    await other.from('users').insert({ name: 'Binh' })

    await wipeDatabase(mongo.connection().queryClient)

    const left = await mongo.connection().db.listCollections().toArray()
    assert.deepEqual(
      left.filter(({ name }) => !name.startsWith('system.')),
      []
    )
    assert.equal(await other.from('users').count(), 1)
  })

  test('refuse to clear the databases of the server', async ({ assert, cleanup }) => {
    const mongo = new MongoDatabase(
      { connection: 'a', connections: { a: { url: MONGO_URL, database: 'admin' } } },
      { async emit() {} }
    )
    cleanup(() => mongo.close())

    await assert.rejects(
      () => wipeDatabase(mongo.connection().queryClient),
      /belongs to the server/
    )
    await assert.rejects(
      () => truncateDatabase(mongo.connection().queryClient),
      /belongs to the server/
    )
  })
})
