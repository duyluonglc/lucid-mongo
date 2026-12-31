import { ClientEncryption, type Binary, type Document, type KMSProviders } from 'mongodb'

import * as errors from '../errors.ts'
import type { Connection } from '../connection/index.ts'
import { isPlainObject } from '../query/filter_builder.ts'
import { normalizeError } from '../client/normalize_error.ts'
import type { EncryptionConfig } from '../types/database.ts'
import { EncryptedValue, type EncryptionSettings } from './encrypted_value.ts'

/**
 * Operators that compare a field with exact values
 */
const EQUALITY_OPERATORS = ['$eq', '$ne', '$in', '$nin']
const LOCAL_KEY_LENGTH = 96
export const DEFAULT_KEY_VAULT = '__keyVault'

function hasEncryptedValues(value: unknown): boolean {
  if (value instanceof EncryptedValue) {
    return true
  }
  if (Array.isArray(value)) {
    return value.some(hasEncryptedValues)
  }
  return isPlainObject(value) && Object.values(value).some(hasEncryptedValues)
}

/**
 * Reads the config, and gives the options for the client of the driver
 */
export function resolveEncryption(name: string, databaseName: string, config: EncryptionConfig) {
  const kmsProviders: KMSProviders = { ...config.kmsProviders }

  if (config.localKey !== undefined) {
    const key = Buffer.from(config.localKey, 'base64')
    if (key.length !== LOCAL_KEY_LENGTH) {
      throw new errors.E_INVALID_MONGO_CONFIG([
        `The "localKey" of the connection "${name}" must have ${LOCAL_KEY_LENGTH} bytes encoded in base64. Create one with "node ace mongo:generate-encryption-key"`,
      ])
    }
    kmsProviders.local = { key }
  }

  const provider = config.provider ?? Object.keys(kmsProviders)[0]
  if (!provider || !Object.hasOwn(kmsProviders, provider)) {
    throw new errors.E_INVALID_MONGO_CONFIG([
      `The encryption of the connection "${name}" needs a "localKey" or "kmsProviders"`,
    ])
  }

  return {
    provider: provider as keyof KMSProviders,
    masterKey: config.masterKey,
    kmsProviders,
    keyVaultNamespace: config.keyVaultNamespace ?? `${databaseName}.${DEFAULT_KEY_VAULT}`,
  }
}

/**
 * Encrypts the values of a connection. They are decrypted by the driver.
 */
export class FieldEncryption {
  #connection: Connection
  #settings: ReturnType<typeof resolveEncryption>
  #keys: Map<string, Promise<Binary>> = new Map()
  #clientEncryption?: ClientEncryption
  #indexed?: Promise<unknown>

  constructor(connection: Connection, settings: ReturnType<typeof resolveEncryption>) {
    this.#connection = connection
    this.#settings = settings
  }

  /**
   * Namespace of the collection that stores the data keys
   */
  get keyVaultNamespace(): string {
    return this.#settings.keyVaultNamespace
  }

  /**
   * Options for the client. Reads are decrypted automatically, and the analysis
   * of the queries is disabled because it needs MongoDB Enterprise or Atlas.
   */
  get driverOptions() {
    const { keyVaultNamespace, kmsProviders } = this.#settings
    return { keyVaultNamespace, kmsProviders, bypassQueryAnalysis: true }
  }

  /**
   * The API of the driver to manage the data keys
   */
  get clientEncryption(): ClientEncryption {
    const { keyVaultNamespace, kmsProviders } = this.#settings
    this.#clientEncryption ??= new ClientEncryption(this.#connection.client, {
      keyVaultNamespace,
      kmsProviders,
    })
    return this.#clientEncryption
  }

  /**
   * Forgets the keys. Called when the connection is closed
   */
  reset() {
    this.#keys.clear()
    this.#indexed = undefined
    this.#clientEncryption = undefined
  }

  /**
   * Id of a data key, which is created the first time it is used
   */
  keyId(name: string): Promise<Binary> {
    const existing = this.#keys.get(name)
    if (existing) {
      return existing
    }

    const key = this.#findOrCreateKey(name).catch((error) => {
      this.#keys.delete(name)
      throw error
    })
    this.#keys.set(name, key)
    return key
  }

  async #findOrCreateKey(name: string): Promise<Binary> {
    const existing = await this.clientEncryption.getKeyByAltName(name)
    if (existing) {
      return existing._id
    }

    /**
     * Two processes must not create different keys with the same name
     */
    this.#indexed ??= this.#createIndex()
    await this.#indexed

    try {
      const { provider, masterKey } = this.#settings
      return await this.clientEncryption.createDataKey(provider, {
        masterKey: masterKey as any,
        keyAltNames: [name],
      })
    } catch (error) {
      const key = await this.clientEncryption.getKeyByAltName(name)
      if (normalizeError(error as Error) instanceof errors.E_UNIQUE_VIOLATION && key) {
        return key._id
      }
      throw error
    }
  }

  #createIndex() {
    const [database, ...collection] = this.keyVaultNamespace.split('.')
    return this.#connection.client
      .db(database)
      .collection(collection.join('.'))
      .createIndex(
        { keyAltNames: 1 },
        { unique: true, partialFilterExpression: { keyAltNames: { $exists: true } } }
      )
  }

  async #encrypt(encrypted: EncryptedValue, forQuery: boolean): Promise<Binary> {
    const { keyName, equality, queryable, contention }: EncryptionSettings = encrypted.settings
    if (forQuery && !equality) {
      throw new errors.E_INVALID_MONGO_QUERY([
        `The encrypted field "${keyName}" can not be used in a condition. Define it with "equality: true"`,
      ])
    }

    const keyId = await this.keyId(keyName)
    if (!queryable) {
      return this.clientEncryption.encrypt(encrypted.reveal(), {
        keyId,
        algorithm: equality
          ? 'AEAD_AES_256_CBC_HMAC_SHA_512-Deterministic'
          : 'AEAD_AES_256_CBC_HMAC_SHA_512-Random',
      })
    }

    if (!equality) {
      return this.clientEncryption.encrypt(encrypted.reveal(), { keyId, algorithm: 'Unindexed' })
    }
    return this.clientEncryption.encrypt(encrypted.reveal(), {
      keyId,
      algorithm: 'Indexed',
      contentionFactor: contention,
      ...(forQuery && { queryType: 'equality' as const }),
    })
  }

  /**
   * Encrypts the values found in a document, or in a filter
   */
  async seal(value: any, forQuery: boolean): Promise<any> {
    return hasEncryptedValues(value) ? this.#seal(value, forQuery) : value
  }

  async #seal(value: any, forQuery: boolean, parent: string = ''): Promise<any> {
    if (value instanceof EncryptedValue) {
      if (forQuery && parent.startsWith('$') && !EQUALITY_OPERATORS.includes(parent)) {
        throw new errors.E_INVALID_MONGO_QUERY([
          `The encrypted field "${value.settings.keyName}" only supports equality, not "${parent}"`,
        ])
      }
      return this.#encrypt(value, forQuery)
    }

    if (Array.isArray(value)) {
      const items: unknown[] = []
      for (const item of value) {
        items.push(await this.#seal(item, forQuery, parent))
      }
      return items
    }

    if (isPlainObject(value)) {
      const result: Document = {}
      for (const [key, item] of Object.entries(value)) {
        result[key] = await this.#seal(item, forQuery, key)
      }
      return result
    }

    return value
  }
}
