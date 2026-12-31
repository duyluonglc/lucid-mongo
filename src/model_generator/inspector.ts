import type { Collection, Document } from 'mongodb'

import { isPlainObject } from '../query/filter_builder.ts'

/**
 * An object with more keys is a dictionary, like a list of settings by user id
 */
const MAX_OBJECT_KEYS = 50
const ID_KEY = /^(\d+|[a-f\d]{24}|[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12})$/i

/**
 * Types of the values found in a field
 */
export type ValueKind =
  | 'null'
  | 'objectId'
  | 'string'
  | 'hexString'
  | 'emptyString'
  | 'integer'
  | 'double'
  | 'long'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'uuid'
  | 'binary'
  | 'vector'
  | 'encrypted'
  | 'object'
  | 'geoPoint'
  | 'array'
  | 'regex'
  | 'other'

/**
 * What has been found in the values of a field, or in the items of an array
 */
export class ValueStats {
  count = 0
  kinds = new Map<ValueKind, number>()

  /**
   * Objects among the values
   */
  object?: ObjectStats

  /**
   * Items of the arrays among the values
   */
  items?: ValueStats

  /**
   * First byte of the encrypted values, which tells the algorithm
   */
  encryptionTypes = new Set<number>()

  add(value: unknown) {
    const kind = kindOf(value)
    this.count++
    this.kinds.set(kind, (this.kinds.get(kind) ?? 0) + 1)

    if (kind === 'object' || kind === 'geoPoint') {
      this.object ??= new ObjectStats(MAX_OBJECT_KEYS)
      this.object.add(value as Document)
    } else if (kind === 'array') {
      this.items ??= new ValueStats()
      for (const item of value as unknown[]) {
        this.items.add(item)
      }
    } else if (kind === 'encrypted') {
      this.encryptionTypes.add((value as { value(): Uint8Array }).value()[0])
    }
  }
}

export class ObjectStats {
  count = 0
  isDictionary = false
  fields = new Map<string, ValueStats>()

  constructor(readonly maxKeys = Number.POSITIVE_INFINITY) {}

  add(document: Document) {
    this.count++
    if (this.isDictionary) {
      return
    }

    for (const [name, value] of Object.entries(document)) {
      const isNew = !this.fields.has(name)
      if (isNew && this.maxKeys !== Number.POSITIVE_INFINITY) {
        if (ID_KEY.test(name) || this.fields.size >= this.maxKeys) {
          this.isDictionary = true
          this.fields.clear()
          return
        }
      }
      if (isNew) {
        this.fields.set(name, new ValueStats())
      }
      this.fields.get(name)!.add(value)
    }
  }
}

function isGeoPoint(value: Document): boolean {
  return (
    Object.keys(value).length === 2 &&
    value.type === 'Point' &&
    Array.isArray(value.coordinates) &&
    value.coordinates.length === 2 &&
    value.coordinates.every((item) => typeof item === 'number')
  )
}

function binaryKind(value: { sub_type: number; value(): Uint8Array }): ValueKind {
  switch (value.sub_type) {
    case 4:
      return 'uuid'
    case 6:
      return 'encrypted'
    case 9:
      // The other formats of vectors are not supported by "column.vector"
      return value.value()[0] === 0x27 ? 'vector' : 'binary'
    default:
      return 'binary'
  }
}

function kindOf(value: any): ValueKind {
  if (value === null || value === undefined) {
    return 'null'
  }
  if (typeof value === 'string') {
    if (value === '') {
      return 'emptyString'
    }
    return /^[a-f\d]{24}$/i.test(value) ? 'hexString' : 'string'
  }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? 'integer' : 'double'
  }
  if (typeof value === 'boolean') {
    return 'boolean'
  }
  if (Array.isArray(value)) {
    return 'array'
  }
  if (value instanceof Date) {
    return 'date'
  }
  if (value instanceof RegExp) {
    return 'regex'
  }

  switch (value._bsontype) {
    case 'ObjectId':
      return 'objectId'
    case 'Decimal128':
      return 'decimal'
    case 'Long':
      return 'long'
    case 'Binary':
      return binaryKind(value)
  }

  if (isPlainObject(value)) {
    return isGeoPoint(value) ? 'geoPoint' : 'object'
  }
  return 'other'
}

/**
 * Reads documents to find their fields. A random sample is used when the
 * collection has more documents than the limit. Zero reads all of them.
 */
export async function inspectCollection(
  collection: Collection,
  limit: number
): Promise<{ stats: ObjectStats; total: number }> {
  /**
   * The options of the connection must not change the types
   */
  const options = {
    promoteValues: true,
    promoteLongs: true,
    promoteBuffers: false,
    useBigInt64: false,
    bsonRegExp: false,
  }

  const total = await collection.estimatedDocumentCount()
  const cursor =
    limit && total > limit
      ? collection.aggregate([{ $sample: { size: limit } }], { ...options, allowDiskUse: true })
      : collection.find({}, options)

  const stats = new ObjectStats()
  for await (const document of cursor) {
    stats.add(document)
  }
  return { stats, total }
}
