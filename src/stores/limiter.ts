/**
 * Follows the database and redis stores of @adonisjs/limiter, by AdonisJS,
 * MIT license
 */
import { configProvider } from '@adonisjs/core'
import string from '@adonisjs/core/helpers/string'
import type { ConfigProvider } from '@adonisjs/core/types'
import RateLimiterBridge from '@adonisjs/limiter/stores/bridge'
import type {
  LimiterConsumptionOptions,
  LimiterManagerStoreFactory,
  LimiterStoreBaseConfig,
} from '@adonisjs/limiter/types'
import type { Document, FindOneAndUpdateOptions } from 'mongodb'
import { RateLimiterMongo } from 'rate-limiter-flexible'

import { E_UNIQUE_VIOLATION } from '../errors.ts'
import type { Connection } from '../connection/index.ts'
import { createIndex, indexOnce, resolveConnection, type MongoStoreOptions } from './shared.ts'

type MongoLimiterStoreConfig = LimiterStoreBaseConfig &
  LimiterConsumptionOptions & { collection?: string }

/**
 * Limiter store using the MongoDB limiter of rate-limiter-flexible. A document
 * has the "key", the consumed "points" and the "expire" date
 */
export class MongoLimiterStore extends RateLimiterBridge {
  #connection: Connection
  #collection: string

  get name() {
    return 'mongodb'
  }

  constructor(connection: Connection, config: MongoLimiterStoreConfig) {
    const collection = config.collection ?? 'rate_limits'

    /**
     * The limiter asks its client for a collection while it is constructed. It
     * gets one that reports the queries and creates the indexes. "this" can
     * only be used once the methods are called
     */
    const operations = {
      findOneAndUpdate: (filter: Document, update: Document, options: FindOneAndUpdateOptions) =>
        this.#findOneAndUpdate(filter, update, options),
      findOne: (filter: Document) =>
        this.#execute('findOne', { filter }, () =>
          this.#connection.collection(this.#collection).findOne(filter)
        ),
      deleteOne: (filter: Document) =>
        this.#execute('deleteOne', { filter }, () =>
          this.#connection.collection(this.#collection).deleteOne(filter)
        ),
    }

    super(
      new RateLimiterMongo({
        storeClient: { collection: () => operations },
        tableName: collection,
        disableIndexesCreation: true,
        /**
         * An empty prefix would give the keys to the queries as they are
         */
        keyPrefix: config.keyPrefix || undefined,
        execEvenly: config.execEvenly,
        points: config.requests,
        duration: string.seconds.parse(config.duration),
        blockDuration: config.blockDuration
          ? string.seconds.parse(config.blockDuration)
          : undefined,
        inMemoryBlockOnConsumed: config.inMemoryBlockOnConsumed,
        inMemoryBlockDuration: config.inMemoryBlockDuration
          ? string.seconds.parse(config.inMemoryBlockDuration)
          : undefined,
      })
    )

    this.#connection = connection
    this.#collection = collection
  }

  /**
   * The limiter recognizes a duplicate key by the code of the driver error
   */
  async #execute<Result>(
    operation: string,
    command: Document,
    callback: () => Promise<Result>
  ): Promise<Result> {
    try {
      return await this.#connection.queryClient.execute(
        { collection: this.#collection, operation, command },
        callback
      )
    } catch (error) {
      throw error instanceof E_UNIQUE_VIOLATION ? error.cause : error
    }
  }

  async #findOneAndUpdate(filter: Document, update: Document, options: FindOneAndUpdateOptions) {
    /**
     * The unique index makes concurrent increments of a new key safe
     */
    await indexOnce(this.#connection, `limiter:${this.#collection}`, () => this.ensureIndexes())

    return this.#execute('findOneAndUpdate', { filter, update, options }, () =>
      this.#connection.collection(this.#collection).findOneAndUpdate(filter, update, options)
    )
  }

  async ensureIndexes(): Promise<void> {
    await createIndex(this.#connection, this.#collection, { expire: 1 }, { expireAfterSeconds: 0 })
    await createIndex(this.#connection, this.#collection, { key: 1 }, { unique: true })
  }

  /**
   * Removes the keys under the "keyPrefix" of this store
   */
  async clear(): Promise<void> {
    this.deleteInMemoryBlockedKeys()

    const { keyPrefix } = this.rateLimiter as RateLimiterMongo & { keyPrefix: string }
    const prefix = `${keyPrefix}:`.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    await this.#connection
      .from(this.#collection)
      .whereRaw({ key: { $regex: `^${prefix}` } })
      .delete()
  }
}

/**
 * Limiter store for "config/limiter.ts"
 */
export function mongoLimiterStore(
  options: MongoStoreOptions & Pick<LimiterStoreBaseConfig, 'keyPrefix' | 'execEvenly'> = {}
): ConfigProvider<LimiterManagerStoreFactory> {
  return configProvider.create(async (app) => {
    const connection = await resolveConnection(app, options.connectionName)

    return (consumption) => new MongoLimiterStore(connection, { ...options, ...consumption })
  })
}
