import { test } from '@japa/runner'
import { ObjectId } from 'mongodb'
import vine, { errors } from '@vinejs/vine'
import type { SchemaTypes } from '@vinejs/vine/types'
import type { TestContext } from '@japa/runner/core'

import { createTestDatabase } from '../helpers.ts'
import { defineValidationRules } from '../../src/integrations/vine.ts'

async function setup({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const { mongo, queries } = createTestDatabase({ cleanup })
  defineValidationRules(mongo)

  const id = new ObjectId()
  await mongo.collection('users').insertOne({ _id: id, email: 'Virk@adonisjs.com', age: 30 })

  return { mongo, queries, id: id.toString() }
}

/**
 * Returns the rule that failed, or the value
 */
async function check(schema: SchemaTypes, value: unknown, field: string = 'email') {
  try {
    const output: any = await vine.validate({
      schema: vine.object({ [field]: schema }),
      data: { [field]: value },
    })
    return output[field]
  } catch (error) {
    if (error instanceof errors.E_VALIDATION_ERROR) {
      return `failed:${(error as any).messages[0].rule}`
    }
    throw error
  }
}

test.group('Vine rules', () => {
  test('unique and exists', async ({ assert, cleanup }) => {
    const { queries } = await setup({ cleanup })
    const unique = vine.string().mongoUnique({ collection: 'users' })
    const exists = vine.string().mongoExists({ collection: 'users' })

    assert.equal(await check(unique, 'Virk@adonisjs.com'), 'failed:mongo.unique')
    assert.equal(await check(unique, 'virk@adonisjs.com'), 'virk@adonisjs.com')
    assert.equal(await check(exists, 'Virk@adonisjs.com'), 'Virk@adonisjs.com')
    assert.equal(await check(exists, 'nobody@adonisjs.com'), 'failed:mongo.exists')
    assert.lengthOf(queries, 4)
  })

  test('compare without the case', async ({ assert, cleanup }) => {
    await setup({ cleanup })
    const options = { collection: 'users', column: 'email', caseInsensitive: true }

    assert.equal(
      await check(vine.string().mongoUnique(options), 'virk@ADONISJS.com'),
      'failed:mongo.unique'
    )
    assert.equal(
      await check(vine.string().mongoExists(options), 'VIRK@adonisjs.com'),
      'VIRK@adonisjs.com'
    )
    assert.equal(
      await check(vine.string().mongoExists(options), 'virk@adonisjs'),
      'failed:mongo.exists'
    )
  })

  test('compare ids as ObjectId', async ({ assert, cleanup }) => {
    const { id } = await setup({ cleanup })

    for (const column of ['id', '_id']) {
      const schema = vine.string().mongoExists({ collection: 'users', column })
      assert.equal(await check(schema, id), id)
      assert.equal(await check(schema, new ObjectId().toString()), 'failed:mongo.exists')
      assert.equal(await check(schema, 'invalid'), 'failed:mongo.exists')
    }
  })

  test('filter the query', async ({ assert, cleanup }) => {
    const { id } = await setup({ cleanup })

    /**
     * Ignore the user that is being updated
     */
    const schema = vine.string().mongoUnique({
      collection: 'users',
      filter: (query) => {
        query.whereNot('_id', new ObjectId(id))
      },
    })
    assert.equal(await check(schema, 'Virk@adonisjs.com'), 'Virk@adonisjs.com')

    const asynchronous = vine.string().mongoExists({
      collection: 'users',
      filter: async (query) => {
        query.where('age', 99)
      },
    })
    assert.equal(await check(asynchronous, 'Virk@adonisjs.com'), 'failed:mongo.exists')
  })

  test('use a callback', async ({ assert, cleanup }) => {
    await setup({ cleanup })
    const schema = vine
      .number()
      .mongoExists(async (mongo, value) => mongo.from('users').where('age', value).exists())

    assert.equal(await check(schema, 30, 'age'), 30)
    assert.equal(await check(schema, 31, 'age'), 'failed:mongo.exists')
    assert.equal(
      await check(vine.number().mongoUnique({ collection: 'users' }), 30, 'age'),
      'failed:mongo.unique'
    )
  })

  test('never run operators given as values', async ({ assert, cleanup }) => {
    await setup({ cleanup })
    const schema = vine.string().mongoExists({ collection: 'users' })
    assert.equal(await check(schema, { $ne: null }), 'failed:string')
  })

  test('validate an ObjectId', async ({ assert, cleanup, expectTypeOf }) => {
    const { id } = await setup({ cleanup })

    assert.equal(await check(vine.objectId(), id), id)
    assert.equal(await check(vine.objectId(), 'invalid'), 'failed:mongo.objectId')
    assert.equal(
      await check(vine.objectId().mongoExists({ collection: 'users', column: 'id' }), id),
      id
    )

    const output = await check(vine.objectId().toObjectId(), id)
    assert.instanceOf(output, ObjectId)
    assert.equal(await check(vine.string().toObjectId(), 'invalid'), 'failed:mongo.objectId')

    const validated = await vine.validate({
      schema: vine.object({ id: vine.objectId().toObjectId() }),
      data: { id },
    })
    expectTypeOf(validated.id).toEqualTypeOf<ObjectId>()
  })
})
