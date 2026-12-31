import { test } from '@japa/runner'
import { ObjectId } from 'mongodb'
import { createTestDatabase } from '../helpers.ts'
import {
  BaseModel,
  column,
  embedsMany,
  embedsOne,
  EmbeddedModel,
  hasMany,
  belongsTo,
  beforeSave,
} from '../../src/orm/main.ts'
class Line extends EmbeddedModel {
  @column({ isPrimary: true }) declare id: ObjectId
  @column() declare unitPrice: number
  @column() declare qty: number
}
class Addr extends EmbeddedModel {
  @column() declare streetName: string
  @embedsMany(() => Line) declare lines: Line[]
}
class Base extends BaseModel {
  @column({ isPrimary: true }) declare id: ObjectId
  @column() declare name: string
  @hasMany(() => Child, { foreignKey: 'ownerId' }) declare children: any
}
class Owner extends Base {
  @column() declare meta: any
  @column() declare counter: number
  @embedsOne(() => Addr) declare addr: Addr | null
  @embedsMany(() => Line) declare orderLines: Line[]
  @column.dateTime() declare seenAt: any
  @beforeSave() static touch(o: Owner) {
    if (o.name === 'trigger') o.counter = 99
  }
}
class Child extends BaseModel {
  @column({ isPrimary: true }) declare id: ObjectId
  @column.objectId() declare ownerId: ObjectId | null
  @column() declare n: number
  @belongsTo(() => Owner, { foreignKey: 'ownerId' }) declare owner: any
}
const go = (c: any) => {
  const r = createTestDatabase(c)
  Base.useDatabase(r.mongo)
  Owner.useDatabase(r.mongo)
  Child.useDatabase(r.mongo)
  return r
}
test.group('Model | edge cases', () => {
  test('partial select then save', async ({ assert, cleanup }) => {
    const { mongo } = go({ cleanup })
    const o = await Owner.create({ name: 'a', meta: { x: 1 }, counter: 1 })
    const p = await Owner.query().select('name').firstOrFail()
    p.name = 'b'
    await p.save()
    const d = (await mongo.from('owners').first())!
    assert.deepEqual([d.name, d.meta, d.counter], ['b', { x: 1 }, 1])
    assert.isTrue(o.id.equals(p.id))
  })
  test('positional update and embedded set', async ({ assert, cleanup }) => {
    const { mongo } = go({ cleanup })
    await Owner.create({
      name: 'a',
      orderLines: [
        { unitPrice: 1, qty: 1 },
        { unitPrice: 5, qty: 2 },
      ],
    })
    await Owner.query()
      .where('orderLines.unitPrice', 5)
      .update((u) => u.set('orderLines.$.unitPrice', 6))
    await Owner.query().update((u) =>
      u.set('orderLines.$[l].qty', 9).arrayFilters([{ 'l.unit_price': 6 }])
    )
    await Owner.query().update({ addr: { streetName: 'x', lines: [{ unitPrice: 3 }] } })
    const d = (await mongo.from('owners').first())!
    assert.deepEqual(
      d.order_lines.map((l: any) => [l.unit_price, l.qty]),
      [
        [1, 1],
        [6, 9],
      ]
    )
    assert.equal(d.addr.street_name, 'x')
    assert.equal(d.addr.lines[0].unit_price, 3)
    await Owner.query().update((u) => u.pull('orderLines', (q) => q.where('unitPrice', '>', 5)))
    assert.lengthOf((await Owner.firstOrFail()).orderLines, 1)
  })
  test('nested embedded list change', async ({ assert, cleanup }) => {
    go({ cleanup })
    await Owner.create({ name: 'a', addr: { streetName: 's', lines: [{ unitPrice: 1 }] } as any })
    const o = await Owner.firstOrFail()
    o.addr!.lines[0].unitPrice = 2
    o.addr!.lines.push({ unitPrice: 7 } as any)
    await o.save()
    const again = await Owner.firstOrFail()
    assert.deepEqual(
      again.addr!.lines.map((l) => l.unitPrice),
      [2, 7]
    )
    assert.instanceOf(again.addr!.lines[1].id, ObjectId)
    o.addr = null
    await o.save()
    assert.isNull((await Owner.firstOrFail()).addr)
  })
  test('inherited relations, not has, cursor preload, cursor pagination', async ({
    assert,
    cleanup,
  }) => {
    go({ cleanup })
    const os = await Owner.createMany([{ name: 'a' }, { name: 'b' }, { name: 'c' }])
    await (os[0] as any).related('children').createMany([{ n: 1 }, { n: 2 }])
    await Child.create({ n: 3 })
    const q = await Owner.query()
      .whereNot((x) => x.has('children' as any))
      .orderBy('name')
    assert.deepEqual(
      q.map((x) => x.name),
      ['b', 'c']
    )
    const seen: number[] = []
    for await (const o of Owner.query()
      .orderBy('name')
      .preload('children' as any)
      .cursor())
      seen.push(o.children.length)
    assert.deepEqual(seen, [2, 0, 0])
    const page = await Owner.query()
      .has('children' as any)
      .cursorPaginate(1)
    assert.lengthOf(page.data, 1)
    assert.isFalse(page.meta.hasMorePages)
    const orphans = await Child.query()
      .preload('owner' as any)
      .orderBy('n')
    assert.deepEqual(
      orphans.map((c) => c.owner?.name ?? null),
      ['a', 'a', null]
    )
    assert.equal(
      await Child.query()
        .doesntHave('owner' as any)
        .count(),
      1
    )
    assert.isEmpty(await Owner.createMany([]))
  })
  test('hook changes, fill, delete key with dots, concurrent save', async ({ assert, cleanup }) => {
    const { mongo } = go({ cleanup })
    const o = await Owner.create({ name: 'a', meta: { 'a.b': 1, 'ok': 1 } })
    o.name = 'trigger'
    await o.save()
    assert.equal((await Owner.firstOrFail()).counter, 99)
    o.meta['a.b'] = 2
    await o.save()
    assert.deepEqual((await Owner.firstOrFail()).meta, { 'a.b': 2, 'ok': 1 })
    o.meta = {}
    await o.save()
    assert.deepEqual((await Owner.firstOrFail()).meta, {})
    o.meta = { 0: 'x' }
    await o.save()
    o.meta[0] = 'y'
    await o.save()
    assert.deepEqual((await Owner.firstOrFail()).meta, { 0: 'y' })
    o.fill({ name: 'z' })
    await o.save()
    const d = (await mongo.from('owners').first())!
    assert.deepEqual(Object.keys(d).sort(), ['_id', 'name'])
    o.seenAt = new Date(5)
    await o.save()
    assert.equal((await Owner.firstOrFail()).seenAt.toMillis(), 5)
    assert.lengthOf(await Owner.query().where('seenAt', new Date(5)), 1)
    assert.lengthOf(await Owner.query().whereIn('id', [o.id.toString(), 'bad']), 1)
    assert.equal(JSON.parse(JSON.stringify(o)).id, o.id.toString())
  })
  test('transaction with has/preload/update + whereHas', async ({ assert, cleanup }) => {
    go({ cleanup })
    const o = await Owner.create({ name: 'a' })
    await Owner.transaction(async (trx) => {
      await Child.create({ n: 1, ownerId: o.id }, { client: trx })
      const r = await Owner.query({ client: trx })
        .has('children' as any)
        .preload('children' as any)
        .withCount('children' as any)
      assert.equal(r[0].$extras.children_count, 1)
      assert.lengthOf(r[0].children, 1)
      await Owner.query({ client: trx })
        .has('children' as any)
        .update({ name: 'q' })
    })
    assert.equal((await Owner.firstOrFail()).name, 'q')
  })
  test('select exclude mix, count alias order, distinct objectId', async ({ assert, cleanup }) => {
    go({ cleanup })
    const os = await Owner.createMany([
      { name: 'a', counter: 1 },
      { name: 'b', counter: 2 },
    ])
    await Child.createMany([
      { n: 1, ownerId: os[1].id },
      { n: 1, ownerId: os[1].id },
    ])
    const r = await Owner.query()
      .exclude('counter')
      .withCount('children' as any)
      .orderBy('children_count', 'desc')
      .paginate(1, 1)
    assert.equal(r[0].name, 'b')
    assert.isUndefined(r[0].counter)
    assert.equal(r.total, 2)
    assert.lengthOf(await Child.query().distinct('ownerId'), 1)
    const e = await Owner.query().exclude('id').first()
    assert.isUndefined(e!.id)
  })
})
