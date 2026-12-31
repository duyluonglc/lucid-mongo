import { ObjectId, type Collection } from 'mongodb'

import * as errors from './errors.ts'
import type { QueryClient } from '../client/query_client.ts'

interface LockDocument {
  _id: string
  owner: string
  expires_at: Date
}

/**
 * A lock stored in a document. The unique "_id" makes acquiring it atomic. It
 * expires unless it is renewed, so a crashed process does not keep it forever.
 */
export class MigrationLock {
  readonly #owner = new ObjectId().toHexString()
  #timer?: NodeJS.Timeout
  #renewal?: Promise<void>
  #isLost = false
  #expiresAt = 0

  constructor(
    private readonly client: QueryClient,
    private readonly collectionName: string,
    private readonly ttl: number = 30_000
  ) {}

  /**
   * True when another process has taken the lock over, or may do it because the
   * lock could not be renewed in time
   */
  get isLost(): boolean {
    return this.#isLost || Date.now() >= this.#expiresAt
  }

  get #collection(): Collection<LockDocument> {
    return this.client.collection<LockDocument>(this.collectionName)
  }

  get #expiration(): Date {
    return new Date(Date.now() + this.ttl)
  }

  #run<Result>(operation: string, command: object, callback: () => Promise<Result>) {
    return this.client.execute({ collection: this.collectionName, operation, command }, callback)
  }

  async acquire(): Promise<void> {
    /**
     * Matches a lock that has expired. A lock still held does not match, so the
     * upsert fails on the duplicate "_id"
     */
    const filter = { _id: 'migrations', expires_at: { $lt: new Date() } }
    const expiration = this.#expiration
    const update = { $set: { owner: this.#owner, expires_at: expiration } }

    try {
      await this.#run('updateOne', { filter, update, options: { upsert: true } }, () =>
        this.#collection.updateOne(filter, update, { upsert: true })
      )
    } catch (error) {
      if ((error as { code?: string }).code === 'E_UNIQUE_VIOLATION') {
        throw new errors.E_UNABLE_ACQUIRE_LOCK([], { cause: error })
      }
      throw error
    }

    this.#expiresAt = expiration.getTime()
    this.#timer = setInterval(() => {
      this.#renewal = this.renew().catch(() => {})
    }, this.ttl / 3)
    this.#timer.unref()
  }

  async renew(): Promise<void> {
    const filter = { _id: 'migrations', owner: this.#owner }
    const expiration = this.#expiration
    const update = { $set: { expires_at: expiration } }

    const { matchedCount } = await this.#run('updateOne', { filter, update }, () =>
      this.#collection.updateOne(filter, update)
    )
    this.#isLost = matchedCount === 0
    this.#expiresAt = expiration.getTime()
  }

  async release(): Promise<void> {
    clearInterval(this.#timer)
    await this.#renewal

    const filter = { _id: 'migrations', owner: this.#owner }
    await this.#run('deleteOne', { filter }, () => this.#collection.deleteOne(filter))
  }
}
