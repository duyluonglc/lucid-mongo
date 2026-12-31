import { MongoClient, type Db } from 'mongodb'

import * as errors from '../errors.ts'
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
  #emitter: MongoEmitter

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
    this.#emitter = emitter
  }

  /**
   * The client of the official driver. Creating it does not open a socket,
   * the driver connects when the first operation is executed.
   */
  get client(): MongoClient {
    if (!this.#client) {
      this.#client = new MongoClient(this.config.url, this.config.options)
      this.#client.on('open', () => void this.#emitter.emit('mongo:connection:connect', this))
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
   * Connects right away. Calling this method is optional
   */
  async connect(): Promise<this> {
    try {
      await this.client.connect()
      return this
    } catch (error) {
      await this.#emitter.emit('mongo:connection:error', [error as Error, this])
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
    await client.close()
    await this.#emitter.emit('mongo:connection:disconnect', this)
  }
}
