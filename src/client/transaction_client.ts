import type { ClientSession, TransactionOptions } from 'mongodb'

import * as errors from '../errors.ts'
import { QueryClient } from './query_client.ts'
import type { Connection } from '../connection/index.ts'

type TransactionEvent = 'commit' | 'rollback'

/**
 * Executes operations within a transaction. MongoDB does not run operations of
 * the same transaction in parallel, so do not use Promise.all with it.
 */
export class TransactionClient extends QueryClient {
  override readonly session: ClientSession
  override readonly isTransaction: boolean = true

  #isCompleted = false
  #listeners: { event: TransactionEvent; callback: () => unknown }[] = []

  constructor(connection: Connection, session: ClientSession) {
    super(connection)
    this.session = session
  }

  get isCompleted(): boolean {
    return this.#isCompleted
  }

  /**
   * Registers a callback to run once the transaction is completed
   */
  after(event: TransactionEvent, callback: () => unknown): this {
    this.#listeners.push({ event, callback })
    return this
  }

  override async transaction(): Promise<never> {
    throw new errors.E_NESTED_TRANSACTION()
  }

  async commit(): Promise<void> {
    if (this.#isCompleted) {
      return
    }

    await this.session.commitTransaction()
    await this.session.endSession()
    await this.complete('commit')
  }

  async rollback(): Promise<void> {
    if (this.#isCompleted) {
      return
    }

    /**
     * The server may have aborted it already
     */
    if (this.session.inTransaction()) {
      await this.session.abortTransaction()
    }
    await this.session.endSession()
    await this.complete('rollback')
  }

  /**
   * Marks the transaction as completed and runs the callbacks
   */
  async complete(event: TransactionEvent): Promise<void> {
    this.#isCompleted = true
    const listeners = this.#listeners.filter((listener) => listener.event === event)
    this.#listeners = []

    for (const { callback } of listeners) {
      await callback()
    }
  }
}

/**
 * Starts a transaction completed by the caller
 */
export async function startTransaction(
  connection: Connection,
  options?: TransactionOptions
): Promise<TransactionClient> {
  const session = connection.client.startSession()
  session.startTransaction(options)
  return new TransactionClient(connection, session)
}

/**
 * Runs the callback in a transaction, with the retry logic of the driver
 */
export async function runTransaction<Result>(
  connection: Connection,
  callback: (trx: TransactionClient) => Promise<Result>,
  options?: TransactionOptions
): Promise<Result> {
  const session = connection.client.startSession()
  let trx: TransactionClient | undefined
  let result: Result

  try {
    result = await session.withTransaction(async () => {
      /**
       * A new client for every attempt drops the callbacks registered by the
       * previous one.
       */
      trx = new TransactionClient(connection, session)
      return callback(trx)
    }, options)
  } catch (error) {
    await trx?.complete('rollback')
    throw QueryClient.normalizeError(error as Error)
  } finally {
    await session.endSession()
  }

  await trx!.complete('commit')
  return result
}
