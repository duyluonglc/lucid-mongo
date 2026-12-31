/*
 * Adapted from @adonisjs/lucid by the AdonisJS core team, MIT license
 */

import { ObjectId } from 'mongodb'
import vine, { Vine, VineNumber, VineString } from '@vinejs/vine'
import type { FieldContext } from '@vinejs/vine/types'

import type { MongoDatabase } from '../database/main.ts'
import { toObjectId } from '../orm/object_id.ts'
import type { VineMongoSearchCallback, VineMongoSearchOptions } from '../types/vine.ts'

export const messages = {
  'mongo.unique': 'The {{ field }} has already been taken',
  'mongo.exists': 'The selected {{ field }} is invalid',
  'mongo.objectId': 'The {{ field }} field must be a valid ObjectId',
}

type SearchRule = 'mongo.unique' | 'mongo.exists'

const objectIdRule = vine.createRule((value, _, field) => {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) {
    field.report(messages['mongo.objectId'], 'mongo.objectId', field)
  }
})

async function documentExists(
  mongo: MongoDatabase,
  value: unknown,
  options: VineMongoSearchOptions<any>,
  field: FieldContext
): Promise<boolean> {
  const column = options.column ?? String(field.name)
  const isId = column === '_id' || column === 'id'
  const query = mongo.connection(options.connection).from(options.collection)

  if (options.caseInsensitive) {
    query.collation({ locale: 'en', strength: 2 })
  }
  query.where(isId ? '_id' : column, isId ? toObjectId(value) : value)

  /**
   * The query builder is thenable, awaiting it would execute the query
   */
  const filtered = options.filter?.(query, value, field)
  if (filtered instanceof Promise) {
    await filtered
  }

  return query.exists()
}

/**
 * Adds the "mongoUnique", "mongoExists" and ObjectId rules to VineJS
 */
export function defineValidationRules(mongo: MongoDatabase) {
  function searchRule(rule: SearchRule) {
    return vine.createRule<VineMongoSearchOptions<any> | VineMongoSearchCallback<any>>(
      async (value, options, field) => {
        if (!field.isValid) {
          return
        }

        /**
         * The callback answers the question of the rule, while the query
         * tells whether a document exists
         */
        const passes =
          typeof options === 'function'
            ? await options(mongo, value, field)
            : (await documentExists(mongo, value, options, field)) === (rule === 'mongo.exists')

        if (!passes) {
          field.report(messages[rule], rule, field)
        }
      }
    )
  }

  const unique = searchRule('mongo.unique')
  const exists = searchRule('mongo.exists')

  VineString.macro('mongoUnique', function (this: VineString, options) {
    return this.use(unique(options))
  })
  VineString.macro('mongoExists', function (this: VineString, options) {
    return this.use(exists(options))
  })
  VineNumber.macro('mongoUnique', function (this: VineNumber, options) {
    return this.use(unique(options))
  })
  VineNumber.macro('mongoExists', function (this: VineNumber, options) {
    return this.use(exists(options))
  })

  VineString.macro('toObjectId', function (this: VineString) {
    return this.use(objectIdRule()).transform((value) => new ObjectId(value))
  })
  Vine.macro('objectId', function () {
    return vine.string().use(objectIdRule())
  })
}
