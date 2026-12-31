import { MongoServerError } from 'mongodb'

import * as errors from '../errors.ts'

/**
 * Replaces some of the errors of the server with the ones of the package
 */
export function normalizeError(error: Error): Error {
  if (!(error instanceof MongoServerError)) {
    return error
  }

  if (error.code === 11000) {
    return new errors.E_UNIQUE_VIOLATION(error)
  }

  /**
   * The driver replaces the message of the server, and drops its code
   */
  if (/Transaction numbers|does not support retryable writes/.test(error.message)) {
    return new errors.E_TRANSACTION_UNSUPPORTED([], { cause: error })
  }

  return error
}
