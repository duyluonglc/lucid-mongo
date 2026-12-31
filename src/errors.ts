import { createError } from '@poppinss/utils/exception'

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
