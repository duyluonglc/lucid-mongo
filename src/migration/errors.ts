import { createError } from '@poppinss/utils/exception'

export const E_UNABLE_ACQUIRE_LOCK = createError(
  'Unable to acquire the migration lock. Another process is running the migrations',
  'E_UNABLE_ACQUIRE_LOCK',
  500
)

export const E_MIGRATION_LOCK_LOST = createError(
  'The migration lock has been taken by another process. No more migrations are executed',
  'E_MIGRATION_LOCK_LOST',
  500
)

export const E_MISSING_SCHEMA_FILES = createError<[name: string]>(
  'Cannot perform rollback. Schema file "%s" is missing',
  'E_MISSING_SCHEMA_FILES',
  500
)

export const E_INVALID_SCHEMA_FILE = createError<[name: string]>(
  'Invalid schema class exported by "%s"',
  'E_INVALID_SCHEMA_FILE',
  500
)

export const E_ROLLBACK_DISABLED = createError(
  'Rollback in production environment is disabled. Check the "config/mongodb.ts" file for options',
  'E_ROLLBACK_DISABLED',
  500
)
