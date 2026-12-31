import { Binary, ObjectId } from 'mongodb'

import type { BaseModel } from '../../orm/base_model.ts'
import { toObjectId } from '../../orm/object_id.ts'
import type { ModelClass } from '../../types/model.ts'
import type { TokenIdentifier } from '../../types/auth.ts'

/**
 * Sessions and tokens are serialized, so ids like ObjectId and UUID become
 * strings. Numbers keep their type, to still match the stored value.
 */
export function serializeId(value: unknown): TokenIdentifier {
  if (typeof value === 'number' || typeof value === 'bigint') {
    return value
  }
  if (value instanceof Binary && value.sub_type === Binary.SUBTYPE_UUID) {
    return value.toUUID().toString()
  }
  return String(value)
}

/**
 * Values that can identify a document. Anything else must find nothing.
 */
export function isIdentifier(value: unknown): boolean {
  return (
    (typeof value === 'string' && value !== '') ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value instanceof ObjectId
  )
}

/**
 * The "_id" of a token. An invalid one is replaced by null, which no token has.
 */
export function tokenId(value: unknown): unknown {
  return isIdentifier(value) ? toObjectId(value) : null
}

/**
 * The primary key of a user, with the type it has in the database
 */
export function tokenableId(user: BaseModel): unknown {
  const { primaryKey } = user.constructor as ModelClass
  return user.$prepareAttribute(primaryKey, user.$primaryKeyValue)
}

/**
 * Reuses the transaction of the user. The model decides the connection
 * otherwise, since "verify" has no user to take it from.
 */
export function clientFor(model: ModelClass, user?: BaseModel) {
  return user?.$trx ?? model.$client()
}
