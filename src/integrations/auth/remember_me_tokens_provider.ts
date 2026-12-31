/*
 * Adapted from the database tokens provider of @adonisjs/auth by the AdonisJS
 * core team, MIT license
 */

import type { Document } from 'mongodb'
import type { Secret } from '@adonisjs/core/helpers'
import { RememberMeToken } from '@adonisjs/auth/session'
import { RuntimeException } from '@adonisjs/core/exceptions'

import type { ModelClass } from '../../types/model.ts'
import type { QueryClient } from '../../client/query_client.ts'
import { createIndex } from './indexes.ts'
import { clientFor, serializeId, tokenableId, tokenId } from './ids.ts'
import type {
  DbRememberMeTokensProviderOptions,
  MongoRememberMeTokensProviderContract,
  TokenIdentifier,
} from '../../types/auth.ts'

/**
 * Stores remember me tokens in a collection
 */
export class DbRememberMeTokensProvider<
  TokenableModel extends ModelClass,
> implements MongoRememberMeTokensProviderContract<TokenableModel> {
  static forModel<TokenableModel extends ModelClass>(
    model: TokenableModel,
    options?: Omit<DbRememberMeTokensProviderOptions<TokenableModel>, 'tokenableModel'>
  ) {
    return new DbRememberMeTokensProvider<TokenableModel>({ tokenableModel: model, ...options })
  }

  protected collection: string
  protected tokenSecretLength: number

  constructor(protected options: DbRememberMeTokensProviderOptions<TokenableModel>) {
    this.collection = options.collection || options.table || 'remember_me_tokens'
    this.tokenSecretLength = options.tokenSecretLength || 40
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
        `Cannot use "${model.name}" model for managing remember me tokens. The value of column "${model.primaryKey}" is undefined or null`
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
    return this.query(clientFor(this.options.tokenableModel, user)).where(
      'tokenable_id',
      tokenableId(user)
    )
  }

  protected documentToRememberMeToken(document: Document): RememberMeToken {
    return new RememberMeToken({
      identifier: serializeId(document._id),
      tokenableId: serializeId(document.tokenable_id),
      hash: document.hash,
      createdAt: document.created_at,
      updatedAt: document.updated_at,
      expiresAt: document.expires_at,
    })
  }

  async create(
    user: InstanceType<TokenableModel>,
    expiresIn: string | number
  ): Promise<RememberMeToken> {
    this.#ensureIsPersisted(user)

    const transientToken = RememberMeToken.createTransientToken(
      serializeId(user.$primaryKeyValue),
      this.tokenSecretLength,
      expiresIn
    )

    const document = {
      tokenable_id: tokenableId(user),
      hash: transientToken.hash,
      created_at: new Date(),
      updated_at: new Date(),
      expires_at: transientToken.expiresAt,
    }

    const client = clientFor(this.options.tokenableModel, user)
    const { insertedId } = await this.query(client).insert({ ...document })

    return new RememberMeToken({
      identifier: serializeId(insertedId),
      tokenableId: transientToken.userId,
      secret: transientToken.secret,
      hash: document.hash,
      createdAt: document.created_at,
      updatedAt: document.updated_at,
      expiresAt: document.expires_at,
    })
  }

  async find(
    user: InstanceType<TokenableModel>,
    identifier: TokenIdentifier
  ): Promise<RememberMeToken | null> {
    const document = await this.queryFor(user).where('_id', tokenId(identifier)).first()
    return document ? this.documentToRememberMeToken(document) : null
  }

  async delete(user: InstanceType<TokenableModel>, identifier: TokenIdentifier): Promise<number> {
    const result = await this.queryFor(user).where('_id', tokenId(identifier)).delete()
    return result.deletedCount
  }

  async all(user: InstanceType<TokenableModel>): Promise<RememberMeToken[]> {
    const documents = await this.queryFor(user).orderBy('_id', 'desc').exec()
    return documents.map((document) => this.documentToRememberMeToken(document))
  }

  async verify(tokenValue: Secret<string>): Promise<RememberMeToken | null> {
    const decodedToken = RememberMeToken.decode(tokenValue.release())
    if (!decodedToken) {
      return null
    }

    const document = await this.query(clientFor(this.options.tokenableModel))
      .where('_id', tokenId(decodedToken.identifier))
      .first()
    if (!document) {
      return null
    }

    const token = this.documentToRememberMeToken(document)
    if (!token.verify(decodedToken.secret) || token.isExpired()) {
      return null
    }

    return token
  }

  async recycle(
    user: InstanceType<TokenableModel>,
    identifier: TokenIdentifier,
    expiresIn: string | number
  ): Promise<RememberMeToken> {
    await this.delete(user, identifier)
    return this.create(user, expiresIn)
  }

  /**
   * Creates the indexes of the collection. The expired tokens are removed by
   * MongoDB with the TTL index.
   */
  async ensureIndexes(): Promise<void> {
    const client = clientFor(this.options.tokenableModel)
    await createIndex(client, this.collection, { tokenable_id: 1 })
    await createIndex(client, this.collection, { hash: 1 })
    await createIndex(client, this.collection, { expires_at: 1 }, { expireAfterSeconds: 0 })
  }
}
