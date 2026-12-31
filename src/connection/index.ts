import {
  MongoClient,
  type ChangeStream,
  type ChangeStreamOptions,
  type Collection,
  type Db,
  type Document,
  type MongoClientOptions,
} from 'mongodb'

import * as errors from '../errors.ts'
import { FileBucket } from '../gridfs/file_bucket.ts'
import { QueryClient } from '../client/query_client.ts'
import { FieldEncryption, resolveEncryption } from '../encryption/field_encryption.ts'
import type { MongoEmitter } from '../types/events.ts'
import type { ConnectionConfig } from '../types/database.ts'

/**
 * Returns the database name found in a connection string. The driver falls
 * back to the "test" database when there is none. We want to know about it.
 */
function databaseFromUrl(url: string): string | undefined {
  const name = url.match(/^mongodb(?:\+srv)?:\/\/[^/?]+\/([^?]+)/)?.[1]
  return name ? decodeURIComponent(name) : undefined
}

/**
 * A named connection. It owns one MongoClient, and hence one connection pool.
 */
export class Connection {
  #client?: MongoClient
  #serverVersion?: Promise<number[]>
  readonly emitter: MongoEmitter

  /**
   * Encrypts the fields of the models, when the connection has "encryption"
   */
  readonly encryption?: FieldEncryption

  /**
   * Executes queries outside of a transaction
   */
  readonly queryClient: QueryClient

  /**
   * Name of the database used by the connection
   */
  readonly databaseName: string

  constructor(
    readonly name: string,
    readonly config: ConnectionConfig,
    emitter: MongoEmitter
  ) {
    if (!config.url) {
      throw new errors.E_INVALID_MONGO_CONFIG([`Missing "url" for the connection "${name}"`])
    }

    const databaseName = config.database || databaseFromUrl(config.url)
    if (!databaseName) {
      throw new errors.E_MISSING_MONGO_DATABASE([name])
    }

    this.databaseName = databaseName
    this.emitter = emitter
    this.queryClient = new QueryClient(this)

    if (config.encryption) {
      const settings = resolveEncryption(name, databaseName, config.encryption)
      this.encryption = new FieldEncryption(this, settings)
    }
  }

  get #clientOptions(): MongoClientOptions | undefined {
    const { options } = this.config
    return this.encryption
      ? {
          ...options,
          autoEncryption: { ...this.encryption.driverOptions, ...options?.autoEncryption },
        }
      : options
  }

  /**
   * The client of the official driver. Creating it does not open a socket,
   * the driver connects when the first operation is executed.
   */
  get client(): MongoClient {
    if (!this.#client) {
      this.#client = new MongoClient(this.config.url, this.#clientOptions)
      this.#client.on('open', () => void this.emitter.emit('mongo:connection:connect', this))
    }

    return this.#client
  }

  /**
   * The database of the official driver
   */
  get db(): Db {
    return this.client.db(this.databaseName)
  }

  /**
   * Collection of the official driver
   */
  collection<Schema extends Document = Document>(name: string): Collection<Schema> {
    return this.db.collection<Schema>(name)
  }

  /**
   * Query builder for a collection
   */
  from<Row extends Document = Document>(collection: string) {
    return this.queryClient.from<Row>(collection)
  }

  /**
   * Aggregation pipeline for a collection
   */
  pipeline<Row = Document>(collection: string | null) {
    return this.queryClient.pipeline<Row>(collection)
  }

  /**
   * Files stored with GridFS
   */
  bucket(name?: string): FileBucket {
    return new FileBucket(this, name)
  }

  /**
   * Changes made to all the collections of the database, with the change stream
   * of the official driver. See "Model.watch" to receive models.
   */
  watch(pipeline: Document[] = [], options?: ChangeStreamOptions): ChangeStream {
    return this.db.watch(pipeline, options)
  }

  /**
   * See "QueryClient.withSession"
   */
  get withSession(): QueryClient['withSession'] {
    return this.queryClient.withSession.bind(this.queryClient) as QueryClient['withSession']
  }

  /**
   * See "QueryClient.transaction"
   */
  get transaction(): QueryClient['transaction'] {
    return this.queryClient.transaction.bind(this.queryClient) as QueryClient['transaction']
  }

  /**
   * Version of the server, like [8, 0, 4]
   */
  serverVersion(): Promise<number[]> {
    this.#serverVersion ??= this.db
      .admin()
      .command({ buildInfo: 1 })
      .then((info) => info.versionArray)
      .catch((error) => {
        this.#serverVersion = undefined
        throw error
      })

    return this.#serverVersion!
  }

  /**
   * Connects right away. Calling this method is optional
   */
  async connect(): Promise<this> {
    try {
      await this.client.connect()
      return this
    } catch (error) {
      await this.emitter.emit('mongo:connection:error', [error as Error, this])
      throw error
    }
  }

  /**
   * Closes the client. The next operation creates a new one
   */
  async close(): Promise<void> {
    const client = this.#client
    if (!client) {
      return
    }

    this.#client = undefined
    this.#serverVersion = undefined
    this.encryption?.reset()
    await client.close()
    await this.emitter.emit('mongo:connection:disconnect', this)
  }
}
