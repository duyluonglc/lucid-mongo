import { test } from '@japa/runner'
import type { Document } from 'mongodb'

import { acc, expr, GeneratedStages, MQL_OPERATORS, search } from '../../src/mql/main.ts'
import { FilterBuilder } from '../../src/query/filter_builder.ts'
import { UpdateBuilder } from '../../src/query/update_builder.ts'

class Stages extends GeneratedStages {
  list: Document[] = []

  protected addStage(stage: Document): this {
    this.list.push(stage)
    return this
  }
}

const bare = (name: string) => name.replace(/^\$/, '')
const point = { type: 'Point', coordinates: [1, 2] }

/**
 * How the builders produce each query operator
 */
const QUERY_METHODS: Record<string, (query: FilterBuilder) => void> = {
  $all: (q) => q.whereAll('a', [1]),
  $and: (q) => q.where('a', '>', 1).where('a', '<', 5),
  $bitsAllClear: (q) => q.whereBitsAllClear('a', 1),
  $bitsAllSet: (q) => q.whereBitsAllSet('a', 1),
  $bitsAnyClear: (q) => q.whereBitsAnyClear('a', 1),
  $bitsAnySet: (q) => q.whereBitsAnySet('a', 1),
  $box: (q) => q.whereWithinBox('a', [0, 0], [1, 1]),
  $center: (q) => q.whereWithinCenter('a', [0, 0], 1),
  $centerSphere: (q) => q.whereWithinCenterSphere('a', [0, 0], 1),
  $elemMatch: (q) => q.whereElemMatch('a', (item) => item.where('b', 1)),
  $eq: (q) => q.where('a', { b: 1 }),
  $exists: (q) => q.whereFieldExists('a'),
  $expr: (q) => q.whereColumn('a', 'b'),
  $geoIntersects: (q) => q.whereGeoIntersects('a', point),
  $geometry: (q) => q.whereGeoWithin('a', point),
  $geoWithin: (q) => q.whereGeoWithin('a', point),
  $gt: (q) => q.where('a', '>', 1),
  $gte: (q) => q.where('a', '>=', 1),
  $in: (q) => q.whereIn('a', [1]),
  $jsonSchema: (q) => q.whereJsonSchema({}),
  $lt: (q) => q.where('a', '<', 1),
  $lte: (q) => q.where('a', '<=', 1),
  $maxDistance: (q) => q.whereNear('a', [0, 0], { max: 1 }),
  $minDistance: (q) => q.whereNear('a', [0, 0], { min: 1 }),
  $mod: (q) => q.whereMod('a', 2, 0),
  $ne: (q) => q.whereNot('a', 1),
  $near: (q) => q.whereNear('a', [0, 0]),
  $nearSphere: (q) => q.whereNearSphere('a', [0, 0]),
  $nin: (q) => q.whereNotIn('a', [1]),
  $nor: (q) => q.whereNot((child) => child.where('a', 1)),
  $not: (q) => q.whereNot('a', '>', 1),
  $or: (q) => q.where('a', 1).orWhere('b', 1),
  $polygon: (q) =>
    q.whereWithinPolygon('a', [
      [0, 0],
      [1, 1],
      [1, 0],
    ]),
  $regex: (q) => q.whereRegex('a', /b/),
  $size: (q) => q.whereSize('a', 1),
  $text: (q) => q.whereText('a'),
  $type: (q) => q.whereType('a', 'string'),
}

const RAW_ONLY_QUERY = ['$comment', '$rand', '$sampleRate', '$where']

const UPDATE_METHODS: Record<string, (update: UpdateBuilder) => void> = {
  $addToSet: (u) => u.addToSet('a', 1),
  $bit: (u) => u.bit('a', 'and', 1),
  $currentDate: (u) => u.currentDate('a'),
  $inc: (u) => u.increment('a'),
  $max: (u) => u.max('a', 1),
  $min: (u) => u.min('a', 1),
  $mul: (u) => u.multiply('a', 2),
  $pop: (u) => u.pop('a'),
  $pull: (u) => u.pull('a', (item) => item.where('b', 1)),
  $pullAll: (u) => u.pullMany('a', [1]),
  $push: (u) => u.push('a', 1),
  $rename: (u) => u.rename('a', 'b'),
  $set: (u) => u.set('a', 1),
  $setOnInsert: (u) => u.setOnInsert('a', 1),
  $unset: (u) => u.unset('a'),
}

/**
 * Whether the operator is one of the keys of the filter
 */
function hasKey(value: unknown, key: string): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  return Object.entries(value).some(([name, item]) => name === key || hasKey(item, key))
}

test.group('MQL | generated operators', () => {
  test('encode expressions', ({ assert }) => {
    assert.deepEqual(expr.add('$a', 1), { $add: ['$a', 1] })
    assert.deepEqual(expr.abs('$a'), { $abs: '$a' })
    assert.deepEqual(expr.concat('$a', ' ', '$b'), { $concat: ['$a', ' ', '$b'] })
    assert.deepEqual(expr.atan2(1, '$x'), { $atan2: [1, '$x'] })
    assert.deepEqual(expr.round('$a'), { $round: ['$a'] })
    assert.deepEqual(expr.round('$a', 2), { $round: ['$a', 2] })
    assert.deepEqual(expr.slice('$a', 2), { $slice: ['$a', 2] })
    assert.deepEqual(expr.slice('$a', 1, 2), { $slice: ['$a', 1, 2] })
    assert.deepEqual(expr.cond({ if: true, then: 1, else: 2 }), {
      $cond: { if: true, then: 1, else: 2 },
    })
    assert.deepEqual(
      expr.switch({ branches: [expr.case({ case: true, then: 1 })], default: undefined }),
      { $switch: { branches: [{ case: true, then: 1 }] } }
    )
    assert.deepEqual(expr.dateToString({ date: '$at', format: '%Y' }), {
      $dateToString: { date: '$at', format: '%Y' },
    })
    assert.deepEqual(expr.in('$a', ['b']), { $in: ['$a', ['b']] })
    assert.deepEqual(expr.literal('$a'), { $literal: '$a' })
    assert.deepEqual(expr.toString('$a'), { $toString: '$a' })
    assert.deepEqual(expr.rand(), { $rand: {} })
    assert.deepEqual(expr.createObjectId(), { $createObjectId: {} })
  })

  test('encode accumulators', ({ assert }) => {
    assert.deepEqual(acc.sum(1), { $sum: 1 })
    assert.deepEqual(acc.count(), { $count: {} })
    assert.deepEqual(acc.push({ a: '$a' }), { $push: { a: '$a' } })
    assert.deepEqual(acc.concatArrays('$a'), { $concatArrays: '$a' })
    assert.deepEqual(acc.setUnion('$a', '$b'), { $setUnion: ['$a', '$b'] })
    assert.deepEqual(acc.top({ sortBy: { a: -1 }, output: '$b' }), {
      $top: { sortBy: { a: -1 }, output: '$b' },
    })
    assert.deepEqual(acc.covariancePop('$a', '$b'), { $covariancePop: ['$a', '$b'] })
  })

  test('encode search operators', ({ assert }) => {
    assert.deepEqual(search.text({ path: 'title', query: 'a' }), {
      text: { path: 'title', query: 'a' },
    })
    assert.deepEqual(search.compound({ must: [search.exists({ path: 'a' })] }), {
      compound: { must: [{ exists: { path: 'a' } }] },
    })
  })

  test('encode stages', ({ assert }) => {
    const stages = new Stages()
      .group({ _id: null, total: acc.sum('$a'), skipped: undefined })
      .unset('a', 'b')
      .count('n')
      .indexStats()
      .search({ ...search.text({ path: 'a', query: 'b' }), index: 'main' })

    assert.deepEqual(stages.list, [
      { $group: { _id: null, total: { $sum: '$a' } } },
      { $unset: ['a', 'b'] },
      { $count: 'n' },
      { $indexStats: {} },
      { $search: { text: { path: 'a', query: 'b' }, index: 'main' } },
    ])
  })

  test('there is a function for every operator', ({ assert }) => {
    const missing = (operators: readonly { name: string }[], target: object) =>
      operators.filter(({ name }) => typeof (target as any)[bare(name)] !== 'function')

    assert.isEmpty(missing(MQL_OPERATORS.expression, expr))
    assert.isEmpty(missing(MQL_OPERATORS.accumulator, acc))
    assert.isEmpty(missing(MQL_OPERATORS.search, search))
    assert.isEmpty(missing(MQL_OPERATORS.stage, GeneratedStages.prototype))
  })

  test('every query operator is covered by the filter builder', ({ assert }) => {
    assert.sameMembers(
      [...Object.keys(QUERY_METHODS), ...RAW_ONLY_QUERY],
      MQL_OPERATORS.query.map(({ name }) => name)
    )

    for (const [operator, apply] of Object.entries(QUERY_METHODS)) {
      const query = new FilterBuilder()
      apply(query)
      assert.isTrue(hasKey(query.toFilter(), operator), operator)
    }
  })

  test('every update operator is covered by the update builder', ({ assert }) => {
    assert.sameMembers(
      Object.keys(UPDATE_METHODS),
      MQL_OPERATORS.update.map(({ name }) => name)
    )

    for (const [operator, apply] of Object.entries(UPDATE_METHODS)) {
      const update = new UpdateBuilder()
      apply(update)
      assert.property(update.toUpdate().update, operator)
    }
  })
})
