/**
 * Adapted from the database store of @adonisjs/session, by AdonisJS,
 * MIT license
 */
import { configProvider } from '@adonisjs/core'
import { MessageBuilder } from '@adonisjs/core/helpers'
import string from '@adonisjs/core/helpers/string'
import type { ConfigProvider } from '@adonisjs/core/types'
import type {
  SessionData,
  SessionEncryption,
  SessionStoreFactory,
  SessionStoreWithTaggingContract,
  TaggedSession,
} from '@adonisjs/session/types'

import type { Connection } from '../connection/index.ts'
import { createIndex, indexOnce, resolveConnection, type MongoStoreOptions } from './shared.ts'

type SessionDocument = {
  _id: string
  data: string
  user_id?: string | null
  expires_at: Date
}

/**
 * Sessions of one request, stored in a collection
 */
export class MongoSessionStore implements SessionStoreWithTaggingContract {
  #connection: Connection
  #collection: string
  #ttl: number
  #encryption?: SessionEncryption

  /**
   * Sessions found while reading. A write to one of them must not bring it
   * back once another request destroyed it
   */
  #found = new Set<string>()

  /**
   * User ids of the new sessions, stored by the write along with the data
   */
  #tags = new Map<string, string>()

  constructor(
    connection: Connection,
    age: string | number,
    options: { collection?: string; encryption?: SessionEncryption } = {}
  ) {
    this.#connection = connection
    this.#collection = options.collection ?? 'sessions'
    this.#ttl = string.seconds.parse(age) * 1000
    this.#encryption = options.encryption
  }

  #query() {
    return this.#connection.from<SessionDocument>(this.#collection)
  }

  #expiresAt() {
    return new Date(Date.now() + this.#ttl)
  }

  #indexes() {
    return indexOnce(this.#connection, `session:${this.#collection}`, () => this.ensureIndexes())
  }

  #parse(contents: string, sessionId: string): SessionData | null {
    try {
      return this.#encryption
        ? this.#encryption.decrypt<SessionData>(contents, sessionId)
        : new MessageBuilder().verify<SessionData>(contents, sessionId)
    } catch {
      return null
    }
  }

  /**
   * The TTL index removes the expired sessions, the other one serves "tagged"
   */
  async ensureIndexes(): Promise<void> {
    await createIndex(
      this.#connection,
      this.#collection,
      { expires_at: 1 },
      { expireAfterSeconds: 0 }
    )
    await createIndex(this.#connection, this.#collection, { user_id: 1 })
  }

  async read(sessionId: string): Promise<SessionData | null> {
    const session = await this.#query().where('_id', sessionId).first()
    if (!session) {
      return null
    }

    /**
     * Removed so that a new session with this id does not get its user id. The
     * condition keeps a session written meanwhile
     */
    if (session.expires_at.getTime() <= Date.now()) {
      await this.#query().where('_id', sessionId).where('expires_at', '<=', new Date()).delete()
      return null
    }

    this.#found.add(sessionId)
    return this.#parse(session.data, sessionId)
  }

  async write(sessionId: string, values: SessionData): Promise<void> {
    await this.#indexes()

    const data = this.#encryption
      ? this.#encryption.encrypt(values, undefined, sessionId)
      : new MessageBuilder().build(values, undefined, sessionId)
    const userId = this.#tags.get(sessionId)
    const document = { data, expires_at: this.#expiresAt(), ...(userId && { user_id: userId }) }
    const query = this.#query().where('_id', sessionId)

    if (this.#found.has(sessionId)) {
      await query.updateOne(document)
    } else {
      await query.upsert(document)
    }
  }

  async destroy(sessionId: string): Promise<void> {
    await this.#query().where('_id', sessionId).delete()
  }

  async touch(sessionId: string): Promise<void> {
    await this.#query()
      .where('_id', sessionId)
      .where('expires_at', '>', new Date())
      .updateOne({ expires_at: this.#expiresAt() })
  }

  async tag(sessionId: string, userId: string | number): Promise<void> {
    /**
     * Writing the tag again for a session that exists would undo an "untag"
     * made meanwhile by another request
     */
    if (!this.#found.has(sessionId)) {
      this.#tags.set(sessionId, String(userId))
    }

    await this.#query()
      .where('_id', sessionId)
      .updateOne({ user_id: String(userId) })
  }

  async untag(sessionId: string, _userId: string | number): Promise<void> {
    this.#tags.delete(sessionId)
    await this.#query().where('_id', sessionId).updateOne({ user_id: null })
  }

  async tagged(userId: string | number): Promise<TaggedSession[]> {
    const sessions = await this.#query()
      .where('user_id', String(userId))
      .where('expires_at', '>', new Date())

    return sessions.flatMap((session) => {
      const data = this.#parse(session.data, session._id)
      return data ? [{ id: session._id, data }] : []
    })
  }
}

/**
 * Session store for "config/session.ts"
 */
export function mongoSessionStore(
  options: MongoStoreOptions & {
    /**
     * Encrypts the session data instead of only signing it
     */
    encrypt?: boolean
  } = {}
): ConfigProvider<SessionStoreFactory> {
  return configProvider.create(async (app) => {
    const connection = await resolveConnection(app, options.connectionName)
    const encryption = options.encrypt ? await app.container.make('encryption') : undefined

    return (_, sessionConfig) =>
      new MongoSessionStore(connection, sessionConfig.age, {
        collection: options.collection,
        encryption,
      })
  })
}
