import { configProvider } from '@adonisjs/core'
import type { ConfigProvider } from '@adonisjs/core/types'
import { errors } from '@adonisjs/lock'
import type { LockStore, StoreFactory } from '@adonisjs/lock/types'

import { E_UNIQUE_VIOLATION } from '../errors.ts'
import type { Connection } from '../connection/index.ts'
import { createIndex, indexOnce, resolveConnection, type MongoStoreOptions } from './shared.ts'

type LockDocument = {
  _id: string
  owner: string
  expires_at: Date | null
}

/**
 * Lock store of verrou. An expired lock is treated as a lock that does not
 * exist, whether the TTL index has removed it or not
 */
export class MongoLockStore implements LockStore {
  #connection: Connection
  #collection: string

  constructor(connection: Connection, options: { collection?: string } = {}) {
    this.#connection = connection
    this.#collection = options.collection ?? 'locks'
  }

  #query() {
    return this.#connection.from<LockDocument>(this.#collection)
  }

  #alive(key: string) {
    return this.#query()
      .where('_id', key)
      .where((query) => {
        query.whereNull('expires_at').orWhere('expires_at', '>', new Date())
      })
  }

  async ensureIndexes(): Promise<void> {
    await createIndex(
      this.#connection,
      this.#collection,
      { expires_at: 1 },
      { expireAfterSeconds: 0 }
    )
  }

  async save(key: string, owner: string, ttl: number | null): Promise<boolean> {
    await indexOnce(this.#connection, `lock:${this.#collection}`, () => this.ensureIndexes())

    /**
     * Takes over an expired lock or creates a new one in a single operation.
     * While the lock is held, the filter matches nothing and the insert of
     * the upsert is rejected by the unique "_id"
     */
    try {
      await this.#query()
        .where('_id', key)
        .where('expires_at', '<=', new Date())
        .upsert({ owner, expires_at: ttl ? new Date(Date.now() + ttl) : null })
      return true
    } catch (error) {
      if (error instanceof E_UNIQUE_VIOLATION) {
        return false
      }
      throw error
    }
  }

  async delete(key: string, owner: string): Promise<void> {
    const result = await this.#alive(key).where('owner', owner).delete()
    if (!result.deletedCount) {
      throw new errors.E_LOCK_NOT_OWNED()
    }
  }

  async forceDelete(key: string): Promise<void> {
    await this.#query().where('_id', key).delete()
  }

  async extend(key: string, owner: string, duration: number): Promise<void> {
    const result = await this.#alive(key)
      .where('owner', owner)
      .updateOne({ expires_at: new Date(Date.now() + duration) })

    if (!result.matchedCount) {
      throw new errors.E_LOCK_NOT_OWNED()
    }
  }

  async exists(key: string): Promise<boolean> {
    return this.#alive(key).exists()
  }

  /**
   * The connection belongs to the application
   */
  async disconnect(): Promise<void> {}
}

/**
 * Lock store for "config/lock.ts"
 */
export function mongoLockStore(options: MongoStoreOptions = {}): ConfigProvider<StoreFactory> {
  return configProvider.create(async (app) => {
    const connection = await resolveConnection(app, options.connectionName)
    return { driver: { factory: () => new MongoLockStore(connection, options) } }
  })
}
