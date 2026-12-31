import { Connection } from './index.ts'
import * as errors from '../errors.ts'
import type { MongoEmitter } from '../types/events.ts'
import type { MongoConfig } from '../types/database.ts'

/**
 * Creates connections on first use and keeps track of them
 */
export class ConnectionManager {
  #config: MongoConfig
  #emitter: MongoEmitter
  #connections: Map<string, Connection> = new Map()

  constructor(config: MongoConfig, emitter: MongoEmitter) {
    this.#config = config
    this.#emitter = emitter
  }

  /**
   * Returns the connection for the given name
   */
  get(name: string): Connection {
    const existing = this.#connections.get(name)
    if (existing) {
      return existing
    }

    if (!Object.hasOwn(this.#config.connections, name)) {
      throw new errors.E_UNKNOWN_MONGO_CONNECTION([name])
    }

    const connection = new Connection(name, this.#config.connections[name], this.#emitter)
    this.#connections.set(name, connection)
    return connection
  }

  /**
   * Closes all the connections. Every connection gets a chance to close, even
   * when another one fails.
   */
  async closeAll(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.#connections.values()].map((connection) => connection.close())
    )

    const failures = results.filter((result) => result.status === 'rejected')
    if (failures.length) {
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        'Unable to close all the MongoDB connections'
      )
    }
  }
}
