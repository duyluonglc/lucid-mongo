import { test } from '@japa/runner'

import { UpdateBuilder } from '../../src/query/update_builder.ts'

test.group('UpdateBuilder', () => {
  test('compile the operators', ({ assert }) => {
    const { update, arrayFilters } = new UpdateBuilder()
      .set({ 'a': 1, 'b.c': 2 })
      .unset('d')
      .increment('e')
      .decrement({ f: 2 })
      .multiply('g', 3)
      .min('h', 1)
      .max('i', 9)
      .rename('j', 'k')
      .currentDate('l')
      .setOnInsert('m', 1)
      .bit('n', 'and', 5)
      .pushMany('o', [1, 2], { position: 0, slice: -5, sort: 1 })
      .addToSet('p', 'x')
      .pop('q', 'first')
      .pull('r', (item) => item.where('price', '>', 10))
      .set('items.$[item].done', true)
      .arrayFilters([{ 'item.id': 1 }])
      .toUpdate()

    assert.deepEqual(update, {
      $set: { 'a': 1, 'b.c': 2, 'items.$[item].done': true },
      $unset: { d: '' },
      $inc: { e: 1, f: -2 },
      $mul: { g: 3 },
      $min: { h: 1 },
      $max: { i: 9 },
      $rename: { j: 'k' },
      $currentDate: { l: { $type: 'date' } },
      $setOnInsert: { m: 1 },
      $bit: { n: { and: 5 } },
      $push: { o: { $each: [1, 2], $position: 0, $slice: -5, $sort: 1 } },
      $addToSet: { p: { $each: ['x'] } },
      $pop: { q: -1 },
      $pull: { r: { price: { $gt: 10 } } },
    })
    assert.deepEqual(arrayFilters, [{ 'item.id': 1 }])
  })

  test('handle values as data', ({ assert }) => {
    const { update } = new UpdateBuilder()
      .push('a', { $each: [1, 2] })
      .addToSet('b', { $each: [1] })
      .pull('c', { $ne: null })
      .toUpdate()

    assert.deepEqual(update, {
      $push: { a: { $each: [{ $each: [1, 2] }] } },
      $addToSet: { b: { $each: [{ $each: [1] }] } },
      $pullAll: { c: [{ $ne: null }] },
    })
  })

  test('reject invalid updates', ({ assert }) => {
    assert.throws(() => new UpdateBuilder().toUpdate(), /The update is empty/)
    assert.throws(() => new UpdateBuilder().set({ a: undefined }), /The value of "a" is undefined/)
    assert.throws(() => new UpdateBuilder().set('$a', 1), /not a valid field name/)
    assert.throws(() => new UpdateBuilder().raw({ a: 1 }), /"a" is not an update operator/)
  })
})
