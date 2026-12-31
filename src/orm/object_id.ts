import { ObjectId } from 'mongodb'

/**
 * Converts the hexadecimal representation of an ObjectId. Other values are kept,
 * so that looking for an invalid id finds nothing.
 */
export function toObjectId(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(toObjectId)
  }

  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value) ? new ObjectId(value) : value
}
