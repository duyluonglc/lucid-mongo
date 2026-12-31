import {
  MongoServerError,
  type ClientSession,
  type Collection,
  type Db,
  type Document,
  type TransactionOptions,
} from 'mongodb'

import * as errors from '../errors.ts'
import type { Connection } from '../connection/index.ts'
import { QueryBuilder } from '../query/query_builder.ts'
import type { MongoQueryEvent } from '../types/query.ts'
import type { TransactionClient } from './transaction_client.ts'

/**
 * Details about an operation, used for reporting
 */
export interface OperationInfo {
  collection: string
  operation: string
  command: Document
  model?: string
  debug?: boolean
}

function rewriteLookup(stage: Document): Document {
  if (!stage.$lookup?.pipeline) {
    return stage
  }

  const { localField, foreignField, pipeline, ...lookup } = stage.$lookup
  const stages = pipeline.map(rewriteLookup)
  if (!localField) {
    return { $lookup: { ...lookup, pipeline: stages } }
  }

  const localValues = {
    $cond: [{ $isArray: '$$localValue' }, '$$localValue', ['$$localValue']],
  }

  return {
    $lookup: {
      ...lookup,
      let: { ...lookup.let, localValue: { $ifNull: [`$${localField}`, null] } },
      pipeline: [{ $match: { $expr: { $in: [`$${foreignField}`, localValues] } } }, ...stages],
    },
  }
}

/**
 * Executes operations on a connection. The one given by a transaction executes
 * them within the session of the transaction.
 */
export class QueryClient {
  readonly session?: ClientSession = undefined
  readonly isTransaction: boolean = false

  constructor(readonly connection: Connection) {}

  get connectionName(): string {
    return this.connection.name
  }

  get debug(): boolean {
    return this.connection.config.debug ?? false
  }

  get db(): Db {
    return this.connection.db
  }

  /**
   * Collection of the official driver. Operations made with it are not part of
   * a transaction, unless you give them the "session" of the client.
   */
  collection<Schema extends Document = Document>(name: string): Collection<Schema> {
    return this.db.collection<Schema>(name)
  }

  /**
   * Query builder for a collection
   */
  from<Row extends Document = Document>(collection: string): QueryBuilder<Row> {
    return new QueryBuilder<Row>(this, collection)
  }

  /**
   * MongoDB 4.4 does not support a "$lookup" that has both a "localField" and a
   * "pipeline". Rewrites these stages for the servers that need it.
   */
  async adaptPipeline(pipeline: Document[]): Promise<Document[]> {
    if (!pipeline.some((stage) => stage.$lookup?.localField && stage.$lookup.pipeline)) {
      return pipeline
    }

    const [major] = await this.connection.serverVersion()
    return major >= 5 ? pipeline : pipeline.map(rewriteLookup)
  }

  /**
   * Runs a callback in a transaction, or starts one that you must commit.
   *
   * MongoDB may ask to retry a transaction, in which case the callback runs
   * again. Use "trx.after('commit')" for the side effects.
   */
  transaction<Result>(
    callback: (trx: TransactionClient) => Promise<Result>,
    options?: TransactionOptions
  ): Promise<Result>
  transaction(options?: TransactionOptions): Promise<TransactionClient>
  async transaction<Result>(
    callbackOrOptions?: ((trx: TransactionClient) => Promise<Result>) | TransactionOptions,
    options?: TransactionOptions
  ): Promise<Result | TransactionClient> {
    const { runTransaction, startTransaction } = await import('./transaction_client.ts')
    return typeof callbackOrOptions === 'function'
      ? runTransaction(this.connection, callbackOrOptions, options)
      : startTransaction(this.connection, callbackOrOptions)
  }

  /**
   * Executes an operation, reports it and normalizes its errors
   */
  async execute<Result>(info: OperationInfo, operation: () => Promise<Result>): Promise<Result> {
    const start = process.hrtime()
    let error: Error | undefined

    try {
      return await operation()
    } catch (reason) {
      error = QueryClient.normalizeError(reason as Error)
      throw error
    } finally {
      if (info.debug ?? this.debug) {
        const event: MongoQueryEvent = {
          connection: this.connectionName,
          database: this.connection.databaseName,
          collection: info.collection,
          operation: info.operation,
          command: info.command,
          inTransaction: this.isTransaction,
          duration: process.hrtime(start),
          ...(info.model && { model: info.model }),
          ...(error && { error }),
        }
        void this.connection.emitter.emit('mongo:query', event)
      }
    }
  }

  static normalizeError(error: Error): Error {
    if (!(error instanceof MongoServerError)) {
      return error
    }

    if (error.code === 11000) {
      return new errors.E_UNIQUE_VIOLATION(error)
    }

    /**
     * The driver replaces the message of the server, and drops its code
     */
    if (/Transaction numbers|does not support retryable writes/.test(error.message)) {
      return new errors.E_TRANSACTION_UNSUPPORTED([], { cause: error })
    }

    return error
  }
}
