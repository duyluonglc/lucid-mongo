import { inspect } from 'node:util'

import * as errors from '../errors.ts'

export interface EncryptionSettings {
  /**
   * Name of the data key
   */
  keyName: string

  /**
   * Equality is the only comparison supported by the encrypted fields
   */
  equality: boolean

  /**
   * Use Queryable Encryption, instead of client-side field level encryption
   */
  queryable: boolean
  contention: number
}

/**
 * A value that must be encrypted before it is sent. It can not be serialized, so
 * an operation that forgets to encrypt it fails, instead of storing the value.
 */
export class EncryptedValue {
  #value: unknown

  constructor(
    value: unknown,
    readonly settings: EncryptionSettings
  ) {
    this.#value = value
  }

  reveal(): unknown {
    return this.#value
  }

  toBSON(): never {
    throw new errors.E_ENCRYPTION_REQUIRED([this.settings.keyName])
  }

  /**
   * The value must not appear in the logs, nor in the "mongo:query" event
   */
  toJSON(): string {
    return '[encrypted]'
  }

  [inspect.custom](): string {
    return '[encrypted]'
  }
}
