/*
 * Adapted from @adonisjs/lucid by the AdonisJS core team, MIT license
 */

import type { ObjectId } from 'mongodb'
import type { FieldContext } from '@vinejs/vine/types'
import type { TransformModifier } from '@vinejs/vine/schema/base/literal'

import type { MongoDatabase } from '../database/main.ts'
import type { QueryBuilder } from '../query/query_builder.ts'

export type VineMongoSearchOptions<ValueType> = {
  collection: string

  /**
   * Defaults to the name of the field. Hexadecimal strings are compared as
   * ObjectId when the column is "_id" or "id".
   */
  column?: string
  connection?: string

  /**
   * Compares with a collation. An index with the same collation is needed to be
   * fast.
   */
  caseInsensitive?: boolean

  /**
   * Adds conditions to the query
   */
  filter?: (query: QueryBuilder, value: ValueType, field: FieldContext) => void | Promise<void>
}

/**
 * Executes the query itself. Return true when the value is unique, or when it
 * exists, depending on the rule.
 */
export type VineMongoSearchCallback<ValueType> = (
  mongo: MongoDatabase,
  value: ValueType,
  field: FieldContext
) => Promise<boolean>

declare module '@vinejs/vine' {
  interface VineMongoRules<ValueType> {
    /**
     * Fails when a document has the value
     */
    mongoUnique(
      options: VineMongoSearchOptions<ValueType> | VineMongoSearchCallback<ValueType>
    ): this

    /**
     * Fails when no document has the value
     */
    mongoExists(
      options: VineMongoSearchOptions<ValueType> | VineMongoSearchCallback<ValueType>
    ): this
  }

  interface VineNumber extends VineMongoRules<number> {}
  interface VineString extends VineMongoRules<string> {
    /**
     * Validates the ObjectId, and converts it. Call it after the other rules
     * of the string.
     */
    toObjectId(): TransformModifier<VineString, ObjectId>
  }

  interface Vine {
    /**
     * String of 24 hexadecimal characters
     */
    objectId(): VineString
  }
}
