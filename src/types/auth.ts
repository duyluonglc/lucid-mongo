/*
 * Adapted from @adonisjs/auth by the AdonisJS core team, MIT license
 */

import type { Secret } from '@adonisjs/core/helpers'
import type { AccessToken } from '@adonisjs/auth/access_tokens'
import type { RememberMeToken } from '@adonisjs/auth/session'

import type { ModelClass } from './model.ts'

/**
 * Value of a primary key once given to a guard, or to a token
 */
export type TokenIdentifier = string | number | BigInt

export type DbAccessTokensProviderOptions<TokenableModel extends ModelClass> = {
  tokenableModel: TokenableModel

  /**
   * Defaults to "auth_access_tokens"
   */
  collection?: string

  /**
   * Alias of "collection", for the config written for Lucid
   */
  table?: string
  expiresIn?: string | number
  tokenSecretLength?: number
  type?: string
  prefix?: string
}

export type DbRememberMeTokensProviderOptions<TokenableModel extends ModelClass> = {
  tokenableModel: TokenableModel

  /**
   * Defaults to "remember_me_tokens"
   */
  collection?: string
  table?: string
  tokenSecretLength?: number
}

export interface MongoAccessTokensProviderContract<Tokenable extends ModelClass> {
  create(
    user: InstanceType<Tokenable>,
    abilities?: string[],
    options?: { name?: string; expiresIn?: string | number }
  ): Promise<AccessToken>
  verify(tokenValue: Secret<string>): Promise<AccessToken | null>
  invalidate(tokenValue: Secret<string>): Promise<boolean>
}

export interface MongoRememberMeTokensProviderContract<Tokenable extends ModelClass> {
  create(user: InstanceType<Tokenable>, expiresIn: string | number): Promise<RememberMeToken>
  verify(tokenValue: Secret<string>): Promise<RememberMeToken | null>
  delete(user: InstanceType<Tokenable>, identifier: TokenIdentifier): Promise<number>
  recycle(
    user: InstanceType<Tokenable>,
    identifier: TokenIdentifier,
    expiresIn: string | number
  ): Promise<RememberMeToken>
}

export type MongoAuthenticatable = ModelClass & {
  rememberMeTokens?: MongoRememberMeTokensProviderContract<any>
}

export type MongoTokenable<TokenableProperty extends string> = ModelClass & {
  [K in TokenableProperty]: MongoAccessTokensProviderContract<any>
}

export type MongoVerifiable = ModelClass & {
  verifyCredentials(uid: string, password: string): Promise<any>
}

export type SessionUserProviderOptions<Model extends MongoAuthenticatable> = {
  model: () => Promise<{ default: Model }>
}

export type TokensUserProviderOptions<
  TokenableProperty extends string,
  Model extends MongoTokenable<TokenableProperty>,
> = {
  tokens: TokenableProperty
  model: () => Promise<{ default: Model }>
}

export type BasicAuthUserProviderOptions<Model extends MongoVerifiable> = {
  model: () => Promise<{ default: Model }>
}
