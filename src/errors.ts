import { createError, Exception } from '@poppinss/utils/exception'

export const E_INVALID_MONGO_CONFIG = createError<[reason: string]>(
  'Invalid MongoDB config. %s',
  'E_INVALID_MONGO_CONFIG',
  500
)

export const E_UNKNOWN_MONGO_CONNECTION = createError<[name: string]>(
  'Unknown MongoDB connection "%s". Make sure it is defined inside the "config/mongodb.ts" file',
  'E_UNKNOWN_MONGO_CONNECTION',
  500
)

export const E_MISSING_MONGO_DATABASE = createError<[name: string]>(
  'Missing database name for the MongoDB connection "%s". Add it to the URL, or define the "database" property',
  'E_MISSING_MONGO_DATABASE',
  500
)

export const E_INVALID_MONGO_QUERY = createError<[reason: string]>(
  'Invalid MongoDB query. %s',
  'E_INVALID_MONGO_QUERY',
  500
)

export const E_ROW_NOT_FOUND = createError('Row not found', 'E_ROW_NOT_FOUND', 404)

export const E_INVALID_CURSOR = createError(
  'The pagination cursor is invalid',
  'E_INVALID_CURSOR',
  400
)

export const E_TRANSACTION_UNSUPPORTED = createError(
  'The MongoDB server does not support transactions. Run it as a replica set, a single node is enough for development',
  'E_TRANSACTION_UNSUPPORTED',
  500
)

export const E_NESTED_TRANSACTION = createError(
  'MongoDB does not support nested transactions',
  'E_NESTED_TRANSACTION',
  500
)

/**
 * Raised when a write is rejected by a unique index
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export class E_UNIQUE_VIOLATION extends Exception {
  static status = 409
  static code = 'E_UNIQUE_VIOLATION'

  /**
   * Fields of the unique index
   */
  readonly fields: string[]

  constructor(error: Error & { keyPattern?: object }) {
    super(error.message, { cause: error })
    this.fields = Object.keys(error.keyPattern ?? {})
  }
}

export const E_INVALID_MODEL = createError<[reason: string]>(
  'Invalid model. %s',
  'E_INVALID_MODEL',
  500
)

export const E_INVALID_ATTRIBUTE = createError<[attribute: string, reason: string]>(
  'Invalid value for "%s". %s',
  'E_INVALID_ATTRIBUTE',
  500
)

export const E_MODEL_DELETED = createError(
  'Cannot mutate a deleted model instance',
  'E_MODEL_DELETED',
  500
)

export const E_STALE_MODEL = createError<[model: string]>(
  'The "%s" has been changed or deleted since it was fetched',
  'E_STALE_MODEL',
  409
)

export const E_UNDEFINED_RELATIONSHIP = createError<[relation: string, model: string]>(
  '"%s" is not defined as a relationship on "%s" model',
  'E_UNDEFINED_RELATIONSHIP',
  500
)

export const E_INVALID_RELATION = createError<[relation: string, reason: string]>(
  'Invalid relationship "%s". %s',
  'E_INVALID_RELATION',
  500
)

export const E_ENCRYPTION_REQUIRED = createError<[key: string]>(
  'The value of "%s" must be encrypted. Define "encryption" for the connection in the "config/mongodb.ts" file',
  'E_ENCRYPTION_REQUIRED',
  500
)
