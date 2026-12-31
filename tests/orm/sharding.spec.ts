import { test } from '@japa/runner'
import type { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import { createTestDatabase } from '../helpers.ts'
import { SchemaBuilder } from '../../src/schema/schema_builder.ts'
import { BaseModel, column, EmbeddedModel, embedsOne } from '../../src/orm/main.ts'

/**
 * Sharded cluster:
 *
 *   docker compose --profile sharded up -d --wait sharded
 *   MONGO_SHARDED_URL="mongodb://localhost:27021" npm run quick:test
 */
const SHARDED_URL = process.env.MONGO_SHARDED_URL

class Region extends EmbeddedModel {
  @column()
  declare countryCode: string
}

function setup(context: Pick<TestContext, 'cleanup'>, url?: string) {
  const { mongo, queries } = createTestDatabase(context, url)

  class Order extends BaseModel {
    static override shardKey: string | string[] = ['tenantId', 'region.countryCode']

    @column({ isPrimary: true })
    declare id: ObjectId

    @column.objectId()
    declare tenantId: ObjectId | string | null

    @embedsOne(() => Region)
    declare region: Region

    @column()
    declare total: number
  }
  Order.useDatabase(mongo)
  return { Order, mongo, queries }
}

const tenantId = '64b7f0000000000000000001'
const values = { tenantId, region: { countryCode: 'vn' }, total: 1 }

test.group('Shard key', () => {
  test('add the shard key to the operations of the instances', async ({ assert, cleanup }) => {
    const { Order, queries } = setup({ cleanup })
    const order = await Order.create(values)
    const filterOf = () => queries.at(-1)!.command.filter
    const expected = { 'tenant_id': order.tenantId, 'region.country_code': 'vn', '_id': order.id }

    order.total = 2
    await order.save()
    assert.deepEqual(filterOf(), expected)
    await order.refresh()
    assert.deepEqual(filterOf(), expected)
    assert.equal(order.total, 2)

    order.region.countryCode = 'jp'
    await order.save()
    assert.deepEqual(filterOf(), expected, 'uses the stored value')
    await order.delete()
    assert.equal(filterOf()['region.country_code'], 'jp')
    assert.equal(await Order.query().count(), 0)
  })

  test('fetch the shard key with the selected fields', async ({ assert, cleanup }) => {
    const { Order, queries } = setup({ cleanup })
    await Order.create(values)
    const order = await Order.query().select('total').firstOrFail()

    assert.equal(order.region.countryCode, 'vn')
    order.total = 5
    await order.save()
    assert.property(queries.at(-1)!.command.filter, 'tenant_id')
  })

  test('leave out a value that is not known', async ({ assert, cleanup }) => {
    const { Order, queries } = setup({ cleanup })
    await Order.create({ tenantId, total: 1 })
    const order = await Order.query().exclude('tenantId').firstOrFail()
    order.total = 2
    await order.save()

    assert.deepEqual(Object.keys(queries.at(-1)!.command.filter), ['_id'])
    assert.equal((await Order.firstOrFail()).total, 2)
  })

  test('reject a shard key that is not a column', async ({ assert, cleanup }) => {
    const { Order } = setup({ cleanup })
    Order.shardKey = 'foo'
    const order = await Order.create(values)
    order.total = 2
    await assert.rejects(() => order.save(), /The shard key "foo" is not defined as a column/)
  })

  test('ignore "shardCollection" on a replica set', async ({ cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const schema = new SchemaBuilder(mongo.connection().queryClient)
    await schema.shardCollection('orders', { tenant_id: 'hashed' }).run()
  })
})

test.group('Shard key | cluster', (group) => {
  group.each.timeout(30_000)

  test('save and delete the documents of a sharded collection', async ({ assert, cleanup }) => {
    const { Order, mongo, queries } = setup({ cleanup }, SHARDED_URL)
    await new SchemaBuilder(mongo.connection().queryClient)
      .shardCollection('orders', { 'tenant_id': 1, 'region.country_code': 1 })
      .run()

    const order = await Order.create(values)
    order.total = 2
    await order.save()

    const { filter } = queries.at(-1)!.command
    const plan = await mongo.collection('orders').find(filter).explain('queryPlanner')
    assert.equal((plan as any).queryPlanner.winningPlan.stage, 'SINGLE_SHARD')

    order.region.countryCode = 'jp'
    await order.save()
    assert.equal((await Order.firstOrFail()).region.countryCode, 'jp')
    await order.delete()
    assert.equal(await Order.query().count(), 0)
  }).skip(!SHARDED_URL, 'Needs a sharded cluster')
})
