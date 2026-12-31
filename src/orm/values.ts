import { BSON } from 'mongodb'
import type { Document } from 'mongodb'

import { isPlainObject } from '../query/filter_builder.ts'

/**
 * Implemented by the values that know how to copy and compare themselves, like
 * the embedded models.
 */
interface Comparable {
  $clone(): unknown
  $equals(other: unknown): boolean
}

function isComparable(value: any): value is Comparable {
  return typeof value?.$clone === 'function' && typeof value.$equals === 'function'
}

/**
 * Copies the values that can be mutated
 */
export function cloneValue<Value>(value: Value): Value
export function cloneValue(value: any): unknown {
  if (isComparable(value)) {
    return value.$clone()
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item))
  }
  if (value instanceof Date) {
    return new Date(value)
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.from(value)
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)]))
  }

  return value
}

export function isEqual(left: any, right: any): boolean {
  if (Object.is(left, right)) {
    return true
  }
  if (typeof left !== 'object' || typeof right !== 'object' || !left || !right) {
    return false
  }
  if (isComparable(left)) {
    return left.$equals(right)
  }
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => isEqual(item, right[index]))
    )
  }
  if (left._bsontype) {
    return (
      left._bsontype === right._bsontype &&
      BSON.EJSON.stringify({ value: left }) === BSON.EJSON.stringify({ value: right })
    )
  }
  if (ArrayBuffer.isView(left)) {
    return (
      ArrayBuffer.isView(right) &&
      Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(
        Buffer.from(right.buffer, right.byteOffset, right.byteLength)
      )
    )
  }
  if (isPlainObject(left)) {
    const keys = Object.keys(left)
    return (
      isPlainObject(right) &&
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && isEqual(left[key], right[key]))
    )
  }

  /**
   * Native dates, and the ones of luxon
   */
  return (
    left.constructor === right.constructor &&
    typeof left.valueOf() === 'number' &&
    left.valueOf() === right.valueOf()
  )
}

/**
 * Collects the changes between two values stored in the same field. Only the
 * properties that changed are updated, so concurrent changes made to the other
 * ones are kept.
 */
export function diffValues(
  path: string,
  before: unknown,
  after: unknown,
  changes: { $set: Document; $unset: Document }
) {
  if (isEqual(before, after)) {
    return
  }

  if (after === undefined) {
    changes.$unset[path] = ''
    return
  }

  const canCompareKeys =
    isPlainObject(before) &&
    isPlainObject(after) &&
    Object.keys(after).length > 0 &&
    [...Object.keys(before), ...Object.keys(after)].every((key) => /^[^$.\0][^.\0]*$/.test(key))

  /**
   * Arrays are replaced. A numeric key is ambiguous, since it may refer to the
   * index of an array.
   */
  if (!canCompareKeys) {
    changes.$set[path] = after
    return
  }

  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    diffValues(`${path}.${key}`, before[key], after[key], changes)
  }
}
