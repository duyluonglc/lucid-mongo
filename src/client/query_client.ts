import {
  type AnyBulkWriteOperation,
  type ClientSession,
  type ClientSessionOptions,
  type Collection,
  type Db,
  type Document,
  type TransactionOptions,
} from 'mongodb'

import { normalizeError } from './normalize_error.ts'
import type { Connection } from '../connection/index.ts'
import { PipelineBuilder } from '../mql/pipeline_builder.ts'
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

/**
 * Applies a function to the pipelines nested in a stage
 */
function mapNestedPipelines(stage: Document, callback: (pipeline: Document[]) => Document[]) {
  const [name, value] = Object.entries(stage)[0] ?? []

  if ((name === '$lookup' || name === '$unionWith') && value.pipeline) {
    return { [name]: { ...value, pipeline: callback(value.pipeline) } }
  }
  if (name === '$facet') {
    return {
      $facet: Object.fromEntries(
        Object.entries<Document[]>(value).map(([facet, pipeline]) => [facet, callback(pipeline)])
      ),
    }
  }

  return stage
}

function usesConciseLookup(pipeline: Document[]): boolean {
  return pipeline.some((stage) => {
    let isFound = !!(stage.$lookup?.localField && stage.$lookup.pipeline)
    mapNestedPipelines(stage, (nested) => {
      isFound ||= usesConciseLookup(nested)
      return nested
    })
    return isFound
  })
}

function rewriteLookups(pipeline: Document[]): Document[] {
  return pipeline.map((original) => {
    const stage: Document = mapNestedPipelines(original, rewriteLookups)
    if (!stage.$lookup?.localField || !stage.$lookup.pipeline) {
      return stage
    }

    const { localField, foreignField, pipeline: stages, ...lookup } = stage.$lookup
    const localValues = {
      $cond: [{ $isArray: '$$localValue' }, '$$localValue', ['$$localValue']],
    }

    /**
     * As with a "localField", both sides can be a list
     */
    const foreignValue = `$${foreignField}`
    const isRelated = {
      $cond: [
        { $isArray: foreignValue },
        { $gt: [{ $size: { $setIntersection: [foreignValue, localValues] } }, 0] },
        { $in: [foreignValue, localValues] },
      ],
    }

    return {
      $lookup: {
        ...lookup,
        let: { ...lookup.let, localValue: { $ifNull: [`$${localField}`, null] } },
        pipeline: [{ $match: { $expr: isRelated } }, ...stages],
      },
    }
  })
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
   * Aggregation pipeline for a collection, or for the database when there is no
   * collection
   */
  pipeline<Row = Document>(collection: string | null): PipelineBuilder<Row> {
    return new PipelineBuilder<Row>(this, collection)
  }

  /**
   * Encrypts the values of the encrypted columns. They can not be serialized, so
   * they fail when the connection has no encryption.
   */
  async seal<Value>(value: Value, forQuery: boolean = false): Promise<Value> {
    const { encryption } = this.connection
    return encryption ? encryption.seal(value, forQuery) : value
  }

  async sealOperations(operations: AnyBulkWriteOperation[]): Promise<AnyBulkWriteOperation[]> {
    if (!this.connection.encryption) {
      return operations
    }

    return Promise.all(
      operations.map(async (operation) => {
        const [[name, options]] = Object.entries<any>(operation)
        const { filter, ...writes } = options
        return {
          [name]: {
            ...(filter && { filter: await this.seal(filter, true) }),
            ...(await this.seal(writes)),
          },
        } as unknown as AnyBulkWriteOperation
      })
    )
  }

  /**
   * MongoDB 4.4 does not support a "$lookup" that has both a "localField" and a
   * "pipeline". Rewrites these stages for the servers that need it.
   */
  async adaptPipeline(original: Document[]): Promise<Document[]> {
    const pipeline = await this.seal(original, true)

    if (!usesConciseLookup(pipeline)) {
      return pipeline
    }

    const [major] = await this.connection.serverVersion()
    return major >= 5 ? pipeline : rewriteLookups(pipeline)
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
   * Runs a callback with a session, outside of a transaction. Reads see the
   * writes made before by the same session, even on a secondary.
   *
   * With "snapshot", all the reads see the database at the same point in time.
   * It is read only, and requires MongoDB 5.
   */
  async withSession<Result>(
    callback: (client: QueryClient) => Promise<Result>,
    options: Pick<ClientSessionOptions, 'causalConsistency' | 'snapshot'> = {}
  ): Promise<Result> {
    const session = this.connection.client.startSession(options)

    try {
      return await callback(new SessionClient(this.connection, session))
    } finally {
      await session.endSession()
    }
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
    return normalizeError(error)
  }
}

/**
 * Executes operations with a session, without a transaction
 */
class SessionClient extends QueryClient {
  constructor(
    connection: Connection,
    override readonly session: ClientSession
  ) {
    super(connection)
  }
}
