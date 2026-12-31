import { test } from '@japa/runner'

import { MongoDatabase } from '../../src/database/main.ts'
import { acc, expr, PipelineBuilder } from '../../src/mql/main.ts'
import { createEmitter, createTestDatabase, MONGO_URL, withoutId } from '../helpers.ts'

async function olderThan(version: number) {
  const mongo = new MongoDatabase(
    { connection: 'primary', connections: { primary: { url: MONGO_URL } } },
    createEmitter().emitter
  )

  try {
    const [major] = await mongo.connection().serverVersion()
    return major < version
  } finally {
    await mongo.close()
  }
}

async function setup({ cleanup }: Parameters<typeof createTestDatabase>[0]) {
  const { mongo, queries } = createTestDatabase({ cleanup })
  const client = mongo.connection().queryClient

  await client.from('users').insertMany([
    { _id: 1 as any, name: 'virk', age: 30, teamId: 1 },
    { _id: 2 as any, name: 'romain', age: 25, teamId: 1 },
    { _id: 3 as any, name: 'julien', age: 40, teamId: 2 },
  ])
  await client.from('teams').insertMany([
    { _id: 1 as any, name: 'core' },
    { _id: 2 as any, name: 'docs' },
  ])
  queries.length = 0

  const users = () => new PipelineBuilder(client, 'users')
  const teams = () => new PipelineBuilder(client, 'teams')

  return { client, queries, users, teams }
}

test.group('MQL | pipeline builder', () => {
  test('match, sort and project', async ({ assert, cleanup }) => {
    const { users } = await setup({ cleanup })

    const rows = await users()
      .match((query) => query.where('age', '>', 25))
      .sort({ age: -1 })
      .skip(1)
      .limit(5)
      .project({ _id: 0, name: 1 })

    assert.deepEqual(rows, [{ name: 'virk' }])
  })

  test('the values of "match" callbacks are not operators', async ({ assert, cleanup }) => {
    const { users } = await setup({ cleanup })
    const builder = users().match((query) => query.where('name', { $ne: null }))

    assert.deepEqual(builder.toPipeline(), [{ $match: { name: { $eq: { $ne: null } } } }])
    assert.deepEqual(await builder, [])
  })

  test('lookup with a pipeline', async ({ assert, cleanup }) => {
    const { teams } = await setup({ cleanup })

    const rows = await teams()
      .lookup({
        from: 'users',
        localField: '_id',
        foreignField: 'teamId',
        as: 'users',
        pipeline: (users) => users.sort({ age: 1 }).project({ _id: 0, name: 1 }),
      })
      .lookup({
        from: 'users',
        let: { team: '$_id' },
        as: 'adults',
        pipeline: (users) =>
          users
            .match({
              $expr: expr.and(expr.eq('$teamId', '$$team'), expr.gt('$age', 26)),
            })
            .count('total'),
      })
      .sort({ _id: 1 })

    assert.deepEqual(rows[0].users, [{ name: 'romain' }, { name: 'virk' }])
    assert.deepEqual(rows[0].adults, [{ total: 1 }])
  })

  test('group, facet and helpers', async ({ assert, cleanup }) => {
    const { users } = await setup({ cleanup })

    const [row] = await users().facet({
      teams: (pipeline) => pipeline.group({ _id: '$teamId', total: acc.sum(1) }).sort({ _id: 1 }),
      oldest: (pipeline) => pipeline.sort({ age: -1 }).limit(1),
      sample: (pipeline) => pipeline.sample(2),
      names: [{ $sortByCount: '$name' }],
    })

    assert.deepEqual(row.teams, [
      { _id: 1, total: 2 },
      { _id: 2, total: 1 },
    ])
    assert.equal(row.oldest[0].name, 'julien')
    assert.lengthOf(row.sample, 2)
    assert.lengthOf(row.names, 3)
  })

  test('union with another collection', async ({ assert, cleanup }) => {
    const { users } = await setup({ cleanup })

    const rows = await users()
      .unionWith({ coll: 'teams', pipeline: (teams) => teams.match({ name: 'core' }) })
      .set({ upper: expr.toUpper('$name') })
      .unset('age', 'teamId')

    assert.lengthOf(rows, 4)
    assert.deepEqual(rows[3], { _id: 1, name: 'core', upper: 'CORE' } as any)
  })

  test('write the results with "merge" and "out"', async ({ assert, cleanup }) => {
    const { client, users } = await setup({ cleanup })

    const merge = users().project({ name: 1 }).merge({ into: 'names', whenMatched: 'replace' })
    assert.deepEqual(await merge, [])
    assert.isNull(await merge.first())

    await users().out({ db: client.db.databaseName, coll: 'copies' })

    assert.equal(await client.from('names').count(), 3)
    assert.equal(await client.from('copies').count(), 3)
  })

  test('window functions', async ({ assert, cleanup }) => {
    const { users } = await setup({ cleanup })

    const rows = await users()
      .setWindowFields({
        partitionBy: '$teamId',
        sortBy: { age: 1 },
        output: {
          rank: acc.rank(),
          running: { ...acc.sum('$age'), window: { documents: ['unbounded', 'current'] } },
        },
      })
      .sort({ _id: 1 })
      .project({ _id: 0, rank: 1, running: 1 })

    assert.deepEqual(withoutId(rows), [
      { rank: 2, running: 55 },
      { rank: 1, running: 25 },
      { rank: 1, running: 40 },
    ])
  }).skip(() => olderThan(5), 'Requires MongoDB 5.0')

  test('geoNear', async ({ assert, cleanup }) => {
    const { client } = await setup({ cleanup })
    await client.collection('places').createIndex({ location: '2dsphere' })
    await client.from('places').insertMany([
      { name: 'far', location: { type: 'Point', coordinates: [10, 10] } },
      { name: 'near', location: { type: 'Point', coordinates: [0, 0.001] } },
    ])

    const rows = await new PipelineBuilder(client, 'places').geoNear({
      near: { type: 'Point', coordinates: [0, 0] },
      distanceField: 'distance',
      spherical: true,
    })

    assert.deepEqual(
      rows.map((row) => row.name),
      ['near', 'far']
    )
    assert.isBelow(rows[0].distance, 200)
  })

  test('graphLookup', async ({ assert, cleanup }) => {
    const { client } = await setup({ cleanup })
    await client
      .from('employees')
      .insertMany([
        { name: 'ceo' },
        { name: 'lead', reportsTo: 'ceo' },
        { name: 'dev', reportsTo: 'lead' },
      ])

    const row = await new PipelineBuilder(client, 'employees')
      .match({ name: 'dev' })
      .graphLookup({
        from: 'employees',
        startWith: '$reportsTo',
        connectFromField: 'reportsTo',
        connectToField: 'name',
        as: 'managers',
      })
      .first()

    assert.sameMembers(
      row!.managers.map((manager: any) => manager.name),
      ['lead', 'ceo']
    )
  })

  test('documents on the database', async ({ assert, cleanup }) => {
    const { client } = await setup({ cleanup })
    const rows = await new PipelineBuilder(client, null).documents([{ a: 1 }])

    assert.deepEqual(rows, [{ a: 1 }])
  }).skip(() => olderThan(6), 'Requires MongoDB 6.0')

  test('read with first and cursor', async ({ assert, cleanup }) => {
    const { users, queries } = await setup({ cleanup })
    const builder = users().sort({ _id: 1 }).as<{ name: string }>()

    const first = await builder.first()
    assert.equal(first!.name, 'virk')
    assert.isNull(await users().match({ name: 'none' }).first())
    assert.lengthOf(await builder, 3)

    queries.length = 0
    const names: string[] = []
    for await (const row of builder.options({ batchSize: 1 }).cursor()) {
      names.push(row.name)
    }

    assert.deepEqual(names, ['virk', 'romain', 'julien'])
    assert.lengthOf(queries, 1)
  })

  test('clone, compile, report and explain', async ({ assert, cleanup }) => {
    const { client, queries } = await setup({ cleanup })
    const base = new PipelineBuilder(client, 'users', undefined, { modelName: 'User' })
    base.match({ teamId: 1 }).options({ comment: 'report' })

    const clone = base.clone().count('total')
    assert.lengthOf(base.toPipeline(), 1)
    assert.deepEqual(clone.toMQL(), {
      collection: 'users',
      operation: 'aggregate',
      pipeline: [{ $match: { teamId: 1 } }, { $count: 'total' }],
      options: { comment: 'report' },
    })

    assert.deepEqual(await clone, [{ total: 2 }] as any)
    assert.equal(queries[0].operation, 'aggregate')
    assert.equal(queries[0].model, 'User')
    assert.equal(queries[0].collection, 'users')

    const plan = await clone.explain()
    assert.equal(plan.ok, 1)
    assert.equal(queries[1].operation, 'explain')
  })

  test('report the errors of the server', async ({ assert, cleanup }) => {
    const { users, queries } = await setup({ cleanup })

    await assert.rejects(() => users().raw({ $nope: {} }).exec())
    await assert.rejects(async () => {
      await users().raw({ $nope: {} }).cursor().next()
    })
    assert.lengthOf(
      queries.filter((query) => query.error),
      2
    )
  })

  test('run within a transaction', async ({ assert, cleanup }) => {
    const { client, users, queries } = await setup({ cleanup })

    await assert.rejects(
      () =>
        client.transaction(async (trx) => {
          await trx.from('users').insert({ name: 'harminder' })
          const rows = await new PipelineBuilder(trx, 'users').count('total')
          assert.deepEqual(rows, [{ total: 4 }] as any)
          throw new Error('rollback')
        }),
      'rollback'
    )

    assert.isTrue(queries.at(-1)!.inTransaction)
    assert.deepEqual(await users().count('total'), [{ total: 3 }] as any)
  })

  test('join the relationships of a model', async ({ assert, cleanup }) => {
    const { client, users } = await setup({ cleanup })
    const builder = new PipelineBuilder(client, 'users', undefined, {
      lookupRelation: (name, as) => [
        { $lookup: { from: `${name}s`, localField: 'teamId', foreignField: '_id', as } },
      ],
    })

    const row = await builder.match({ _id: 1 }).lookupRelation('team').first()
    assert.equal(row!.team[0].name, 'core')
    assert.throws(() => users().lookupRelation('team'), /only available/)
  })
})
