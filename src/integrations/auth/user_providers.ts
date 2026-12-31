/*
 * Adapted from the Lucid user providers of @adonisjs/auth by the AdonisJS core
 * team, MIT license
 */

import { symbols } from '@adonisjs/auth'
import type { Secret } from '@adonisjs/core/helpers'
import type { AccessToken } from '@adonisjs/auth/access_tokens'
import type { RememberMeToken } from '@adonisjs/auth/session'
import { RuntimeException } from '@adonisjs/core/exceptions'

import type { ModelClass } from '../../types/model.ts'
import { isIdentifier, serializeId } from './ids.ts'
import type {
  BasicAuthUserProviderOptions,
  MongoAuthenticatable,
  MongoRememberMeTokensProviderContract,
  MongoTokenable,
  MongoVerifiable,
  SessionUserProviderOptions,
  TokenIdentifier,
  TokensUserProviderOptions,
} from '../../types/auth.ts'

export interface GuardUser<RealUser> {
  getId(): TokenIdentifier
  getOriginal(): RealUser
}

/**
 * Lazy loads the model, and converts its instances to the users of the guards
 */
abstract class ModelUserProvider<Model extends ModelClass> {
  declare [symbols.PROVIDER_REAL_USER]: InstanceType<Model>

  protected model?: Model

  constructor(protected importModel: () => Promise<{ default: Model }>) {}

  protected async getModel(): Promise<Model> {
    if (this.model && !('hot' in import.meta)) {
      return this.model
    }

    const imported = await this.importModel()
    this.model = imported.default
    return this.model
  }

  async createUserForGuard(user: InstanceType<Model>): Promise<GuardUser<InstanceType<Model>>> {
    const model = await this.getModel()
    if (user instanceof model === false) {
      throw new RuntimeException(
        `Invalid user object. It must be an instance of the "${model.name}" model`
      )
    }

    return {
      getId() {
        if (!user.$primaryKeyValue) {
          throw new RuntimeException(
            `Cannot use "${model.name}" model for authentication. The value of column "${model.primaryKey}" is undefined or null`
          )
        }

        return serializeId(user.$primaryKeyValue)
      },
      getOriginal() {
        return user
      },
    }
  }
}

abstract class FindableUserProvider<Model extends ModelClass> extends ModelUserProvider<Model> {
  async findById(identifier: TokenIdentifier): Promise<GuardUser<InstanceType<Model>> | null> {
    if (!isIdentifier(identifier)) {
      return null
    }

    const model = await this.getModel()
    const user = await (model as ModelClass).find(identifier)
    return user ? this.createUserForGuard(user as InstanceType<Model>) : null
  }
}

export class SessionMongoUserProvider<
  Model extends MongoAuthenticatable,
> extends FindableUserProvider<Model> {
  constructor(protected options: SessionUserProviderOptions<Model>) {
    super(options.model)
  }

  protected async getTokensProvider(): Promise<MongoRememberMeTokensProviderContract<any>> {
    const model = await this.getModel()
    if (!model.rememberMeTokens) {
      throw new RuntimeException(
        `Cannot use "${model.name}" model for verifying remember me tokens. Make sure to assign a token provider to the model.`
      )
    }

    return model.rememberMeTokens
  }

  async createRememberToken(
    user: InstanceType<Model>,
    expiresIn: string | number
  ): Promise<RememberMeToken> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.create(user, expiresIn)
  }

  async verifyRememberToken(tokenValue: Secret<string>): Promise<RememberMeToken | null> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.verify(tokenValue)
  }

  /**
   * The typo is part of the contract of the session guard
   */
  async deleteRemeberToken(
    user: InstanceType<Model>,
    identifier: TokenIdentifier
  ): Promise<number> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.delete(user, identifier)
  }

  async recycleRememberToken(
    user: InstanceType<Model>,
    identifier: TokenIdentifier,
    expiresIn: string | number
  ): Promise<RememberMeToken> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.recycle(user, identifier, expiresIn)
  }
}

export class AccessTokensMongoUserProvider<
  TokenableProperty extends string,
  Model extends MongoTokenable<TokenableProperty>,
> extends FindableUserProvider<Model> {
  constructor(protected options: TokensUserProviderOptions<TokenableProperty, Model>) {
    super(options.model)
  }

  protected async getTokensProvider() {
    const model = await this.getModel()
    if (!model[this.options.tokens]) {
      throw new RuntimeException(
        `Cannot use "${model.name}" model for verifying access tokens. Make sure to assign a token provider to the model.`
      )
    }

    return model[this.options.tokens]
  }

  async createToken(
    user: InstanceType<Model>,
    abilities?: string[],
    options?: { name?: string; expiresIn?: string | number }
  ): Promise<AccessToken> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.create(user, abilities, options)
  }

  async invalidateToken(tokenValue: Secret<string>): Promise<boolean> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.invalidate(tokenValue)
  }

  async verifyToken(tokenValue: Secret<string>): Promise<AccessToken | null> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.verify(tokenValue)
  }
}

export class BasicAuthMongoUserProvider<
  Model extends MongoVerifiable,
> extends ModelUserProvider<Model> {
  constructor(protected options: BasicAuthUserProviderOptions<Model>) {
    super(options.model)
  }

  async verifyCredentials(
    uid: string,
    password: string
  ): Promise<GuardUser<InstanceType<Model>> | null> {
    const model = await this.getModel()
    try {
      const user = await model.verifyCredentials(uid, password)
      return await this.createUserForGuard(user)
    } catch {
      return null
    }
  }
}

export function sessionUserProvider<Model extends MongoAuthenticatable>(
  options: SessionUserProviderOptions<Model>
): SessionMongoUserProvider<Model> {
  return new SessionMongoUserProvider(options)
}

export function tokensUserProvider<
  TokenableProperty extends string,
  Model extends MongoTokenable<TokenableProperty>,
>(
  options: TokensUserProviderOptions<TokenableProperty, Model>
): AccessTokensMongoUserProvider<TokenableProperty, Model> {
  return new AccessTokensMongoUserProvider(options)
}

export function basicAuthUserProvider<Model extends MongoVerifiable>(
  options: BasicAuthUserProviderOptions<Model>
): BasicAuthMongoUserProvider<Model> {
  return new BasicAuthMongoUserProvider(options)
}
