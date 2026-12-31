import { test } from '@japa/runner'
import { DateTime } from 'luxon'

import { FilterBuilder, likeToRegex } from '../../src/query/filter_builder.ts'

const filter = (callback: (query: FilterBuilder) => void) => {
  const query = new FilterBuilder()
  callback(query)
  return query.toFilter()
}

test.group('FilterBuilder | compile', () => {
  test('{name}')
    .with<
      { name: string; build: (query: FilterBuilder) => void; expected: Record<string, unknown> }[]
    >([
      { name: 'no conditions', build: () => {}, expected: {} },
      { name: 'equality', build: (q) => q.where('a', 1), expected: { a: 1 } },
      { name: 'operator', build: (q) => q.where('a', '>=', 1), expected: { a: { $gte: 1 } } },
      { name: 'object', build: (q) => q.where({ a: 1, b: null }), expected: { a: 1, b: null } },
      {
        name: 'and has precedence over or',
        build: (q) => q.where('a', 1).orWhere('b', 2).where('c', 3),
        expected: { $or: [{ a: 1 }, { b: 2, c: 3 }] },
      },
      {
        name: 'same field twice',
        build: (q) => q.where('a', '>', 1).where('a', '<', 5),
        expected: { $and: [{ a: { $gt: 1 } }, { a: { $lt: 5 } }] },
      },
      {
        name: 'groups',
        build: (q) => q.where('a', 1).where((g) => void g.where('b', 2).orWhere('c', 3)),
        expected: { a: 1, $or: [{ b: 2 }, { c: 3 }] },
      },
      {
        name: 'empty groups',
        build: (q) => q.where('a', 1).orWhere(() => {}),
        expected: { a: 1 },
      },
      { name: 'not equal', build: (q) => q.whereNot('a', 1), expected: { a: { $ne: 1 } } },
      { name: 'double negation', build: (q) => q.whereNot('a', '!=', 1), expected: { a: 1 } },
      {
        name: 'negated operator',
        build: (q) => q.whereNot('a', '>', 1),
        expected: { a: { $not: { $gt: 1 } } },
      },
      {
        name: 'negated group',
        build: (q) => q.whereNot((g) => void g.where('a', 1).orWhere('b', 2)),
        expected: { $nor: [{ $or: [{ a: 1 }, { b: 2 }] }] },
      },
      {
        name: 'negated object',
        build: (q) => q.whereNot({ a: 1, b: 2 }),
        expected: { $nor: [{ a: 1, b: 2 }] },
      },
      { name: 'in', build: (q) => q.whereIn('a', []), expected: { a: { $in: [] } } },
      { name: 'not in', build: (q) => q.whereNotIn('a', [1]), expected: { a: { $nin: [1] } } },
      {
        name: 'negated in',
        build: (q) => q.whereNot('a', 'in', [1]).whereNot('b', 'not in', [2]),
        expected: { a: { $nin: [1] }, b: { $in: [2] } },
      },
      {
        name: 'between',
        build: (q) => q.whereBetween('a', [1, 2]).whereNotBetween('b', [3, 4]),
        expected: { a: { $gte: 1, $lte: 2 }, b: { $not: { $gte: 3, $lte: 4 } } },
      },
      {
        name: 'null',
        build: (q) => q.whereNull('a').whereNotNull('b'),
        expected: { a: null, b: { $ne: null } },
      },
      {
        name: 'like',
        build: (q) => q.whereLike('a', 'x%').where('b', 'not ilike', '%y'),
        expected: { a: /^x/, b: { $not: /^[\s\S]*y$/i } },
      },
      {
        name: 'columns',
        build: (q) => q.whereColumn('a', '>', 'b').orWhereColumn('c', 'd'),
        expected: { $or: [{ $expr: { $gt: ['$a', '$b'] } }, { $expr: { $eq: ['$c', '$d'] } }] },
      },
      {
        name: 'elemMatch',
        build: (q) => q.whereElemMatch('a', (item) => void item.where('b', '>', 1).where('c', 2)),
        expected: { a: { $elemMatch: { b: { $gt: 1 }, c: 2 } } },
      },
      {
        name: 'near',
        build: (q) => q.whereNear('a', [105, 21], { max: 10 }),
        expected: {
          a: {
            $near: { $geometry: { type: 'Point', coordinates: [105, 21] }, $maxDistance: 10 },
          },
        },
      },
      {
        name: 'raw filters',
        build: (q) => q.where('a', 1).whereRaw({ a: { $exists: true } }),
        expected: { $and: [{ a: 1 }, { a: { $exists: true } }] },
      },
      {
        name: 'conditional',
        build: (q) => q.if(true, (y) => y.where('a', 1)).unless(true, (y) => y.where('b', 1)),
        expected: { a: 1 },
      },
      {
        name: 'dates of luxon',
        build: (q) => q.where('a', DateTime.fromMillis(0)),
        expected: { a: new Date(0) },
      },
    ])
    .run(({ assert }, { build, expected }) => {
      assert.deepEqual(filter(build), expected)
    })
})

test.group('FilterBuilder | untrusted values', () => {
  const payload = { $ne: null }

  test('compare objects instead of executing them', ({ assert }) => {
    assert.deepEqual(
      filter((q) => q.where('a', payload).where({ b: payload })),
      { a: { $eq: payload }, b: { $eq: payload } }
    )
    assert.deepEqual(
      filter((q) => q.where('a', '>', payload).whereNot('b', payload)),
      { a: { $gt: payload }, b: { $ne: payload } }
    )
    assert.deepEqual(
      filter((q) => q.where('a', /x/)),
      { a: { $eq: /x/ } }
    )
  })

  test('reject operators used as field names', ({ assert }) => {
    assert.throws(() => filter((q) => q.where({ $where: 'sleep(1000)' })), /not a valid field name/)
    assert.throws(() => filter((q) => q.where('$expr', 1)), /not a valid field name/)
  })

  test('reject undefined values', ({ assert }) => {
    assert.throws(() => filter((q) => q.where('a', undefined)), /The value of "a" is undefined/)
    assert.throws(() => filter((q) => q.where({ a: undefined })), /The value of "a" is undefined/)
    assert.throws(() => filter((q) => q.whereIn('a', [undefined])), /is undefined/)
  })

  test('reject unknown operators', ({ assert }) => {
    assert.throws(
      () => filter((q) => q.where('a', 'constructor' as any, 1)),
      /Unknown operator "constructor"/
    )
    assert.throws(() => filter((q) => q.whereIn('a', payload as any)), /Expected an array/)
  })
})

test.group('likeToRegex', () => {
  test('"{pattern}" on "{text}"')
    .with([
      { pattern: 'a%', text: 'abc', matches: true },
      { pattern: 'a%', text: 'ba', matches: false },
      { pattern: '%b%', text: 'a\nbc', matches: true },
      { pattern: 'a_c', text: 'abc', matches: true },
      { pattern: 'a_c', text: 'ac', matches: false },
      { pattern: 'a.c', text: 'abc', matches: false },
      { pattern: '(a+)[b]', text: '(a+)[b]', matches: true },
      { pattern: '100\\%', text: '100%', matches: true },
      { pattern: '100\\%', text: '1000', matches: false },
      { pattern: 'ABC', text: 'abc', matches: false },
      { pattern: '%', text: '', matches: true },
    ])
    .run(({ assert }, { pattern, text, matches }) => {
      assert.equal(likeToRegex(pattern, false).test(text), matches)
    })
})
