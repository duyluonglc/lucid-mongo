import type { Collection, Document } from 'mongodb'

import * as errors from '../errors.ts'
import type { Connection } from '../connection/index.ts'
import type { MongoEmitter, MongoEventsList } from '../types/events.ts'
import type { MongoConfig } from '../types/database.ts'
import { ConnectionManager } from '../connection/manager.ts'
import { prettyPrint } from '../query/pretty_print.ts'

export { Connection } from '../connection/index.ts'
export { ConnectionManager } from '../connection/manager.ts'
export { FieldEncryption } from '../encryption/field_encryption.ts'
export { QueryClient } from '../client/query_client.ts'
export { TransactionClient } from '../client/transaction_client.ts'
export { FilterBuilder } from '../query/filter_builder.ts'
export { UpdateBuilder } from '../query/update_builder.ts'
export { BulkBuilder } from '../query/bulk_builder.ts'
export { QueryBuilder } from '../query/query_builder.ts'
export { SimplePaginator } from '../query/simple_paginator.ts'
export { prettyPrint } from '../query/pretty_print.ts'
export { FileBucket } from '../gridfs/file_bucket.ts'
export { ModelChangeStream } from '../change_stream/main.ts'

/**
 * Used outside of AdonisJS, when no emitter is given. The provider prints the
 * queries of the applications
 */
function createDefaultEmitter(config: MongoConfig): MongoEmitter {
  return {
    emit(event, data) {
      if (event === 'mongo:query' && config.prettyPrintDebugQueries) {
        prettyPrint(data as MongoEventsList['mongo:query'])
      }
    },
  }
}

/**
 * Entry point to the configured MongoDB connections
 */
export class MongoDatabase {
  readonly manager: ConnectionManager
  readonly primaryConnectionName: string

  constructor(
    readonly config: MongoConfig,
    emitter: MongoEmitter = createDefaultEmitter(config)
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
    return this.connection().collection<Schema>(name)
  }

  /**
   * Query builder for a collection of the default connection
   */
  from<Row extends Document = Document>(collection: string) {
    return this.connection().from<Row>(collection)
  }

  /**
   * Aggregation pipeline for a collection of the default connection
   */
  pipeline<Row = Document>(collection: string | null) {
    return this.connection().pipeline<Row>(collection)
  }

  /**
   * Files of the default connection
   */
  bucket(name?: string) {
    return this.connection().bucket(name)
  }

  /**
   * Changes made to the database of the default connection
   */
  watch(...args: Parameters<Connection['watch']>) {
    return this.connection().watch(...args)
  }

  /**
   * Runs a callback with a session of the default connection
   */
  get withSession(): Connection['withSession'] {
    return this.connection().withSession
  }

  /**
   * Starts a transaction on the default connection
   */
  get transaction(): Connection['transaction'] {
    return this.connection().transaction
  }

  /**
   * Closes all the connections
   */
  async close(): Promise<void> {
    await this.manager.closeAll()
  }
}
