/**
 * Behaves like the database driver of bentocache, by Julien Ripouteau,
 * MIT license
 */
import { configProvider } from '@adonisjs/core'
import type { ConfigProvider } from '@adonisjs/core/types'
import type { CreateDriverResult, L2CacheDriver } from 'bentocache/types'

import type { Connection } from '../connection/index.ts'
import { createIndex, indexOnce, resolveConnection, type MongoStoreOptions } from './shared.ts'

type CacheDocument = {
  _id: string
  value: string
  expires_at: Date | null
}

/**
 * L2 driver of bentocache storing the entries in a collection
 */
export class MongoCacheDriver implements L2CacheDriver {
  readonly type = 'l2'

  #connection: Connection
  #collection: string
  #prefix: string

  constructor(connection: Connection, options: { collection?: string; prefix?: string } = {}) {
    this.#connection = connection
    this.#collection = options.collection ?? 'cache'
    this.#prefix = options.prefix?.replace(/:+$/, '') ?? ''
  }

  #key(key: string) {
    return this.#prefix ? `${this.#prefix}:${key}` : key
  }

  #query() {
    return this.#connection.from<CacheDocument>(this.#collection)
  }

  /**
   * Entry of a key, unless it has expired
   */
  #alive(key: string) {
    return this.#query()
      .where('_id', this.#key(key))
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

  namespace(namespace: string): MongoCacheDriver {
    return new MongoCacheDriver(this.#connection, {
      collection: this.#collection,
      prefix: this.#key(namespace),
    })
  }

  async get(key: string): Promise<string | undefined> {
    const entry = await this.#alive(key).first()
    return entry?.value
  }

  async has(key: string): Promise<boolean> {
    return this.#alive(key).exists()
  }

  async pull(key: string): Promise<string | undefined> {
    const entry = await this.#alive(key).findOneAndDelete()
    return entry?.value
  }

  /**
   * The "ttl" is in milliseconds. Without one, the entry never expires
   */
  async set(key: string, value: string, ttl?: number): Promise<boolean> {
    await indexOnce(this.#connection, `cache:${this.#collection}`, () => this.ensureIndexes())
    await this.#query()
      .where('_id', this.#key(key))
      .upsert({ value, expires_at: ttl ? new Date(Date.now() + ttl) : null })

    return true
  }

  async delete(key: string): Promise<boolean> {
    const result = await this.#query().where('_id', this.#key(key)).delete()
    return result.deletedCount > 0
  }

  async deleteMany(keys: string[]): Promise<boolean> {
    if (!keys.length) {
      return true
    }

    const result = await this.#query()
      .whereIn(
        '_id',
        keys.map((key) => this.#key(key))
      )
      .delete()

    return result.deletedCount > 0
  }

  /**
   * Removes the entries of this namespace and of the ones inside it
   */
  async clear(): Promise<void> {
    const query = this.#query()

    if (this.#prefix) {
      const prefix = `${this.#prefix}:`.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
      query.whereRaw({ _id: { $regex: `^${prefix}` } })
    }

    await query.delete()
  }

  /**
   * Removes the expired entries without waiting for the TTL index
   */
  async prune(): Promise<void> {
    await this.#query().where('expires_at', '<=', new Date()).delete()
  }

  /**
   * The connection belongs to the application
   */
  async disconnect(): Promise<void> {}
}

/**
 * Driver for the L2 layer of a store in "config/cache.ts"
 */
export function mongoCacheDriver(
  options: MongoStoreOptions & { prefix?: string } = {}
): ConfigProvider<CreateDriverResult<L2CacheDriver>> {
  return configProvider.create(async (app) => {
    const connection = await resolveConnection(app, options.connectionName)
    const driverOptions = {
      collection: options.collection,
      prefix: options.prefix || 'bentocache',
    }

    return {
      options: driverOptions,
      factory: (config: { collection?: string; prefix?: string }) =>
        new MongoCacheDriver(connection, config),
    }
  })
}
