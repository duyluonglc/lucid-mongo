/*
 * Adapted from the database tokens provider of @adonisjs/auth by the AdonisJS
 * core team, MIT license
 */

import type { Document } from 'mongodb'
import type { Secret } from '@adonisjs/core/helpers'
import { AccessToken } from '@adonisjs/auth/access_tokens'
import { RuntimeException } from '@adonisjs/core/exceptions'

import type { ModelClass } from '../../types/model.ts'
import type { QueryClient } from '../../client/query_client.ts'
import { createIndex } from './indexes.ts'
import { clientFor, serializeId, tokenableId, tokenId } from './ids.ts'
import type {
  DbAccessTokensProviderOptions,
  MongoAccessTokensProviderContract,
  TokenIdentifier,
} from '../../types/auth.ts'

/**
 * Stores opaque access tokens in a collection
 */
export class DbAccessTokensProvider<
  TokenableModel extends ModelClass,
> implements MongoAccessTokensProviderContract<TokenableModel> {
  static forModel<TokenableModel extends ModelClass>(
    model: TokenableModel,
    options?: Omit<DbAccessTokensProviderOptions<TokenableModel>, 'tokenableModel'>
  ) {
    return new DbAccessTokensProvider<TokenableModel>({ tokenableModel: model, ...options })
  }

  protected type: string
  protected prefix: string
  protected collection: string
  protected tokenSecretLength: number

  constructor(protected options: DbAccessTokensProviderOptions<TokenableModel>) {
    this.collection = options.collection || options.table || 'auth_access_tokens'
    this.tokenSecretLength = options.tokenSecretLength || 40
    this.type = options.type || 'auth_token'
    this.prefix = options.prefix || 'oat_'
  }

  #ensureIsPersisted(user: InstanceType<TokenableModel>) {
    const model = this.options.tokenableModel
    if (user instanceof model === false) {
      throw new RuntimeException(
        `Invalid user object. It must be an instance of the "${model.name}" model`
      )
    }

    if (!user.$primaryKeyValue) {
      throw new RuntimeException(
        `Cannot use "${model.name}" model for managing access tokens. The value of column "${model.primaryKey}" is undefined or null`
      )
    }
  }

  protected query(client: QueryClient) {
    return client.from(this.collection)
  }

  /**
   * Query for the tokens of a user
   */
  protected queryFor(user: InstanceType<TokenableModel>) {
    this.#ensureIsPersisted(user)
    return this.query(clientFor(this.options.tokenableModel, user))
      .where('tokenable_id', tokenableId(user))
      .where('type', this.type)
  }

  protected documentToAccessToken(document: Document): AccessToken {
    return new AccessToken({
      identifier: serializeId(document._id),
      tokenableId: serializeId(document.tokenable_id),
      type: document.type,
      name: document.name,
      hash: document.hash,
      abilities: document.abilities,
      createdAt: document.created_at,
      updatedAt: document.updated_at,
      lastUsedAt: document.last_used_at,
      expiresAt: document.expires_at,
    })
  }

  async create(
    user: InstanceType<TokenableModel>,
    abilities: string[] = ['*'],
    options?: { name?: string; expiresIn?: string | number }
  ): Promise<AccessToken> {
    this.#ensureIsPersisted(user)

    const transientToken = AccessToken.createTransientToken(
      serializeId(user.$primaryKeyValue),
      this.tokenSecretLength,
      options?.expiresIn || this.options.expiresIn
    )

    const document = {
      tokenable_id: tokenableId(user),
      type: this.type,
      name: options?.name || null,
      hash: transientToken.hash,
      abilities,
      created_at: new Date(),
      updated_at: new Date(),
      last_used_at: null,
      expires_at: transientToken.expiresAt || null,
    }

    const client = clientFor(this.options.tokenableModel, user)
    const { insertedId } = await this.query(client).insert({ ...document })

    return new AccessToken({
      identifier: serializeId(insertedId),
      tokenableId: transientToken.userId,
      type: document.type,
      prefix: this.prefix,
      secret: transientToken.secret,
      name: document.name,
      hash: document.hash,
      abilities: document.abilities,
      createdAt: document.created_at,
      updatedAt: document.updated_at,
      lastUsedAt: document.last_used_at,
      expiresAt: document.expires_at,
    })
  }

  async find(
    user: InstanceType<TokenableModel>,
    identifier: TokenIdentifier
  ): Promise<AccessToken | null> {
    const document = await this.queryFor(user).where('_id', tokenId(identifier)).first()
    return document ? this.documentToAccessToken(document) : null
  }

  async delete(user: InstanceType<TokenableModel>, identifier: TokenIdentifier): Promise<number> {
    const result = await this.queryFor(user).where('_id', tokenId(identifier)).delete()
    return result.deletedCount
  }

  async deleteAll(user: InstanceType<TokenableModel>): Promise<number> {
    const result = await this.queryFor(user).delete()
    return result.deletedCount
  }

  /**
   * Tokens of a user, the recently used ones first and the unused ones last
   */
  async all(user: InstanceType<TokenableModel>): Promise<AccessToken[]> {
    const documents = await this.queryFor(user)
      .orderBy('last_used_at', 'desc')
      .orderBy('_id', 'desc')
      .exec()

    return documents.map((document) => this.documentToAccessToken(document))
  }

  /**
   * The token is marked as used only once its secret has been checked
   */
  async verify(tokenValue: Secret<string>): Promise<AccessToken | null> {
    const decodedToken = AccessToken.decode(this.prefix, tokenValue.release())
    if (!decodedToken) {
      return null
    }

    const client = clientFor(this.options.tokenableModel)
    const id = tokenId(decodedToken.identifier)
    const document = await this.query(client).where('_id', id).where('type', this.type).first()
    if (!document) {
      return null
    }

    const lastUsedAt = new Date()
    const accessToken = this.documentToAccessToken({ ...document, last_used_at: lastUsedAt })
    if (!accessToken.verify(decodedToken.secret) || accessToken.isExpired()) {
      return null
    }

    await this.query(client).where('_id', document._id).updateOne({ last_used_at: lastUsedAt })
    return accessToken
  }

  /**
   * Deletes a token. Knowing its id is not enough, the secret must match too.
   */
  async invalidate(tokenValue: Secret<string>): Promise<boolean> {
    const decodedToken = AccessToken.decode(this.prefix, tokenValue.release())
    if (!decodedToken) {
      return false
    }

    const query = this.query(clientFor(this.options.tokenableModel))
      .where('_id', tokenId(decodedToken.identifier))
      .where('type', this.type)

    const document = await query.first()
    if (!document || !this.documentToAccessToken(document).verify(decodedToken.secret)) {
      return false
    }

    const result = await query.delete()
    return result.deletedCount > 0
  }

  /**
   * Creates the indexes of the collection. The expired tokens are removed by
   * MongoDB with the TTL index.
   */
  async ensureIndexes(): Promise<void> {
    const client = clientFor(this.options.tokenableModel)
    await createIndex(client, this.collection, { tokenable_id: 1, type: 1 })
    await createIndex(client, this.collection, { hash: 1 })
    await createIndex(client, this.collection, { expires_at: 1 }, { expireAfterSeconds: 0 })
  }
}
