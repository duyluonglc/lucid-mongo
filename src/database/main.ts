import type { Collection, Document } from 'mongodb'

import * as errors from '../errors.ts'
import type { Connection } from '../connection/index.ts'
import type { MongoEmitter } from '../types/events.ts'
import type { MongoConfig } from '../types/database.ts'
import { ConnectionManager } from '../connection/manager.ts'

export { Connection } from '../connection/index.ts'
export { ConnectionManager } from '../connection/manager.ts'
export { MongoCheck } from './checks/mongo_check.ts'

/**
 * Entry point to the configured MongoDB connections
 */
export class MongoDatabase {
  readonly manager: ConnectionManager
  readonly primaryConnectionName: string

  constructor(
    readonly config: MongoConfig,
    emitter: MongoEmitter
  ) {
    if (!config?.connection || !config.connections) {
      throw new errors.E_INVALID_MONGO_CONFIG([
        'Make sure the "config/mongodb.ts" file defines "connection" and "connections"',
      ])
    }

    this.manager = new ConnectionManager(config, emitter)
    this.primaryConnectionName = config.connection
  }

  /**
   * Returns a connection. Uses the default one when no name is given
   */
  connection(name: string = this.primaryConnectionName): Connection {
    return this.manager.get(name)
  }

  /**
   * Returns a collection of the official driver from the default connection
   */
  collection<Schema extends Document = Document>(name: string): Collection<Schema> {
    return this.connection().db.collection<Schema>(name)
  }

  /**
   * Closes all the connections
   */
  async close(): Promise<void> {
    await this.manager.closeAll()
  }
}
