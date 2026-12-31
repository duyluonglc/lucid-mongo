import { test } from '@japa/runner'
import type { Document } from 'mongodb'

import * as errors from '../../src/errors.ts'
import { createTestDatabase, withoutId } from '../helpers.ts'
import type { MongoDatabase } from '../../src/database/main.ts'

const USERS = [
  { name: 'An', age: 20, city: 'Hanoi', tags: ['a', 'b'], address: { zip: 1 } },
  { name: 'Binh', age: 30, city: 'Hue', tags: ['b'], address: { zip: 2 } },
  { name: 'Chi', age: 40, city: 'Hanoi', tags: [], address: { zip: 3 } },
  { name: 'Dung', age: 30, city: 'Saigon', tags: ['c'], address: { zip: 4 } },
]

async function seed(mongo: MongoDatabase) {
  await mongo.from('users').insertMany(USERS.map((user) => ({ ...user })))
}

const names = (rows: Document[]) => rows.map((row) => row.name)

test.group('QueryBuilder | read', () => {
  test('filter, sort and select', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const rows = await mongo
      .from('users')
      .where('age', '>=', 30)
      .whereNot('city', 'Hue')
      .orderBy('age', 'desc')
      .select('name', 'address.zip')
      .exclude('_id')

    assert.deepEqual(rows, [
      { name: 'Chi', address: { zip: 3 } },
      { name: 'Dung', address: { zip: 4 } },
    ])
  })

  test('sort by many fields with offset and limit', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const query = mongo
      .from('users')
      .orderBy([{ field: 'age', direction: 'desc' }, 'name'])
      .offset(1)
      .limit(2)
    assert.deepEqual(names(await query), ['Binh', 'Dung'])
    assert.equal(await query.count(), 2)
  })

  test('match arrays', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)
    const users = () => mongo.from('users').orderBy('name')

    assert.deepEqual(names(await users().whereArrayContains('tags', 'b')), ['An', 'Binh'])
    assert.deepEqual(names(await users().whereAll('tags', ['a', 'b'])), ['An'])
    assert.deepEqual(names(await users().whereSize('tags', 0)), ['Chi'])
    assert.deepEqual(names(await users().whereType('tags', 'array').whereLike('name', '%n%')), [
      'An',
      'Binh',
      'Dung',
    ])
  })

  test('do not match when a value contains an operator', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)
    assert.isEmpty(await mongo.from('users').where({ name: { $ne: null } }))
    assert.lengthOf(await mongo.from('users').whereRaw({ name: { $ne: null } }), 4)
  })

  test('fetch a single row', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const query = mongo.from('users').where('city', 'Hanoi').orderBy('name')
    assert.equal((await query.first())?.name, 'An')
    assert.lengthOf(await query, 2, 'first() does not change the query')
    assert.isNull(await mongo.from('users').where('name', 'X').first())
    await assert.rejects(
      () => mongo.from('users').where('name', 'X').firstOrFail(),
      'Row not found'
    )
    assert.isTrue(await query.exists())
    assert.isFalse(await mongo.from('users').where('name', 'X').exists())
  })

  test('calculate aggregates', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)
    const users = () => mongo.from('users')

    assert.equal(await users().count(), 4)
    assert.equal(await users().estimatedCount(), 4)
    assert.equal(await users().sum('age'), 120)
    assert.equal(await users().avg('age'), 30)
    assert.equal(await users().min('age'), 20)
    assert.equal(await users().where('city', 'Hanoi').max('age'), 40)
    assert.isNull(await users().where('city', 'X').max('age'))
    assert.equal(await users().where('city', 'X').sum('age'), 0)
    assert.sameMembers(await users().distinct('tags'), ['a', 'b', 'c'])
    assert.deepEqual(await users().orderBy('name').pluck('address.zip'), [1, 2, 3, 4])
  })

  test('paginate', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const page = await mongo.from('users').orderBy('name').paginate(2, 3)
    page.baseUrl('/users').queryString({ city: 'x' })

    assert.lengthOf(page, 1)
    assert.deepEqual(
      page.map((row) => row.name),
      ['Dung']
    )
    assert.deepEqual(page.getMeta(), {
      total: 4,
      perPage: 3,
      currentPage: 2,
      lastPage: 2,
      firstPage: 1,
      firstPageUrl: '/users?city=x&page=1',
      lastPageUrl: '/users?city=x&page=2',
      nextPageUrl: null,
      previousPageUrl: '/users?city=x&page=1',
    })
    await assert.rejects(() => mongo.from('users').paginate(0), /"page" must be an integer/)
  })

  test('paginate with a cursor over duplicated values', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const query = mongo.from('users').orderBy('age', 'desc').select('name')
    const visited: string[] = []
    let cursor: string | null = null
    do {
      const page = await query.cursorPaginate(1, cursor)
      visited.push(...names(page.data))
      cursor = page.meta.nextCursor
    } while (cursor)

    assert.deepEqual(visited, ['Chi', 'Binh', 'Dung', 'An'])
    await assert.rejects(() => query.cursorPaginate(1, 'abc'), 'The pagination cursor is invalid')
  })

  test('iterate over the rows', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const rows: Document[] = []
    for await (const row of mongo.from('users').orderBy('name').batchSize(2).cursor()) {
      rows.push(row)
    }
    assert.deepEqual(names(rows), ['An', 'Binh', 'Chi', 'Dung'])

    const sizes: number[] = []
    for await (const chunk of mongo.from('users').chunks(3)) {
      sizes.push(chunk.length)
    }
    assert.deepEqual(sizes, [3, 1])
  })

  test('query locations', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.collection('places').createIndex({ location: '2dsphere' })
    await mongo.from('places').insertMany([
      { name: 'far', location: { type: 'Point', coordinates: [106.7, 10.8] } },
      { name: 'near', location: { type: 'Point', coordinates: [105.85, 21.03] } },
    ])

    const places = () => mongo.from('places')
    assert.deepEqual(names(await places().whereNear('location', [105.8, 21])), ['near', 'far'])
    assert.deepEqual(names(await places().whereNear('location', [105.8, 21], { max: 10_000 })), [
      'near',
    ])
    assert.deepEqual(
      names(await places().whereWithinCenterSphere('location', [106.7, 10.8], 1 / 6378.1)),
      ['far']
    )
  })

  test('count and paginate by distance', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.collection('places').createIndex({ location: '2dsphere' })
    await mongo.from('places').insertMany([
      { name: 'far', open: true, location: { type: 'Point', coordinates: [106.7, 10.8] } },
      { name: 'near', open: true, location: { type: 'Point', coordinates: [105.85, 21.03] } },
      { name: 'closed', open: false, location: { type: 'Point', coordinates: [105.85, 21.03] } },
    ])

    const places = (max?: number) =>
      mongo.from('places').where('open', true).whereNear('location', [105.8, 21], { max })
    assert.equal(await places().count(), 2)
    assert.equal(await places(10_000).count(), 1)
    assert.deepEqual(await places().distinct('open'), [true])

    const page = await places().paginate(1, 1)
    assert.equal(page.total, 2)
    assert.equal(page[0].name, 'near')
  })

  test('search text', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.collection('posts').createIndex({ title: 'text' })
    await mongo.from('posts').insertMany([{ title: 'coffee' }, { title: 'coffee coffee tea' }])

    const rows = await mongo
      .from('posts')
      .whereText('coffee')
      .selectMeta('score')
      .orderByMeta('score')
    assert.lengthOf(rows, 2)
    assert.isAbove(rows[0].score, rows[1].score)
  })

  test('expose the compiled query', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const query = mongo.from('users').where('age', 1).orderBy('age').limit(5).comment('test')

    assert.deepEqual(query.toMQL(), {
      collection: 'users',
      operation: 'find',
      filter: { age: 1 },
      options: { sort: { age: 1 }, limit: 5, comment: 'test' },
    })
    assert.property(await query.explain(), 'queryPlanner')
  })
})

test.group('QueryBuilder | write', () => {
  test('update documents', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    const result = await mongo.from('users').where('city', 'Hanoi').update({ city: 'HN' })
    assert.equal(result.modifiedCount, 2)

    await mongo
      .from('users')
      .where('name', 'An')
      .update((update) => update.increment('age', 5).push('tags', 'z').unset('address'))
    assert.deepEqual(withoutId(await mongo.from('users').where('name', 'An')), [
      { name: 'An', age: 25, city: 'HN', tags: ['a', 'b', 'z'] },
    ])

    await mongo.from('users').updatePipeline([{ $set: { next: { $add: ['$age', 1] } } }])
    assert.equal((await mongo.from('users').where('name', 'Chi').first())?.next, 41)

    await mongo.from('users').where('name', 'Chi').decrement('age', 10)
    assert.equal((await mongo.from('users').where('name', 'Chi').first())?.age, 30)
  })

  test('upsert', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const upsert = () =>
      mongo
        .from('counters')
        .where('name', 'visits')
        .upsert((update) => update.increment('value').setOnInsert('unit', 'x'))

    assert.equal((await upsert()).upsertedCount, 1)
    assert.equal((await upsert()).upsertedCount, 0)
    assert.deepEqual(withoutId(await mongo.from('counters')), [
      { name: 'visits', value: 2, unit: 'x' },
    ])
  })

  test('find and modify', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)
    const oldest = () => mongo.from('users').orderBy('age', 'desc')

    assert.equal((await oldest().findOneAndUpdate({ age: 50 }))?.age, 50)
    assert.equal(
      (await oldest().findOneAndUpdate({ age: 51 }, { returnDocument: 'before' }))?.age,
      50
    )
    assert.equal((await oldest().findOneAndReplace({ name: 'New', age: 60 }))?.name, 'New')
    assert.equal((await oldest().findOneAndDelete())?.name, 'New')
    assert.isNull(await oldest().where('name', 'X').findOneAndDelete())
    assert.equal(await mongo.from('users').count(), 3)
  })

  test('refuse to ignore the limit of a write', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await seed(mongo)

    await assert.rejects(
      () => mongo.from('users').limit(1).delete(),
      /"delete" does not support "orderBy", "limit" and "offset"/
    )
    assert.equal(await mongo.from('users').count(), 4)
    assert.equal((await mongo.from('users').where('age', 30).delete()).deletedCount, 2)
  })

  test('bulk write', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const result = await mongo
      .from('users')
      .bulkWrite([
        { insertOne: { document: { name: 'A' } } },
        { updateOne: { filter: { name: 'A' }, update: { $set: { age: 1 } } } },
      ])
    assert.equal(result.insertedCount, 1)
    assert.equal(result.modifiedCount, 1)
  })

  test('report duplicates with a dedicated error', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.collection('users').createIndex({ email: 1 }, { unique: true })
    await mongo.from('users').insert({ email: 'a' })

    const error = await mongo
      .from('users')
      .insert({ email: 'a' })
      .catch((reason) => reason)
    assert.instanceOf(error, errors.E_UNIQUE_VIOLATION)
    assert.equal(error.status, 409)
    assert.deepEqual(error.fields, ['email'])
  })
})

test.group('QueryBuilder | events', () => {
  test('report cursors', async ({ assert, cleanup }) => {
    const { mongo, queries } = createTestDatabase({ cleanup })
    for await (const row of mongo.from('users').cursor()) {
      assert.exists(row)
    }
    assert.lengthOf(queries, 1)
  })

  test('report queries and failures', async ({ assert, cleanup }) => {
    const { mongo, queries } = createTestDatabase({ cleanup })
    await mongo.from('users').where('a', 1)
    await mongo.from('users').debug(false)
    await assert.rejects(() => mongo.from('users').whereRaw({ $foo: 1 }))

    assert.lengthOf(queries, 2)
    assert.containSubset(queries[0], {
      connection: 'primary',
      collection: 'users',
      operation: 'find',
      command: { filter: { a: 1 } },
      inTransaction: false,
    })
    assert.instanceOf(queries[1].error, Error)
  })
})
