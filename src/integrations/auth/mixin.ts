/*
 * Adapted from the Lucid mixin of @adonisjs/auth by the AdonisJS core team,
 * MIT license
 */

import { errors } from '@adonisjs/auth'
import type { Hash, HashManager } from '@adonisjs/core/hash'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { NormalizeConstructor } from '@adonisjs/core/types/helpers'

import { beforeSave } from '../../orm/decorators.ts'
import type { BaseModel } from '../../orm/base_model.ts'

type UserWithUserFinderRow = {
  verifyPassword(plainPassword: string): Promise<boolean>
  validatePassword(plainPassword: string, passwordFieldName?: string): Promise<void>
}

type UserWithUserFinderClass<
  Model extends NormalizeConstructor<typeof BaseModel> = NormalizeConstructor<typeof BaseModel>,
> = Model & {
  hashPassword<T extends UserWithUserFinderClass>(this: T, user: InstanceType<T>): Promise<void>
  findForAuth<T extends UserWithUserFinderClass>(
    this: T,
    uids: string[],
    value: string
  ): Promise<InstanceType<T> | null>
  verifyCredentials<T extends UserWithUserFinderClass>(
    this: T,
    uid: string,
    password: string
  ): Promise<InstanceType<T>>
  new (...args: any[]): UserWithUserFinderRow
}

/**
 * Adds the lookup of users and the verification of passwords to a model. The
 * password is hashed before the model is saved. Queries that update many
 * documents do not call hooks, so they store the value as it is.
 */
export function withAuthFinder(
  hash: (() => Hash) | HashManager<any>,
  options?: { uids?: string[]; passwordColumnName?: string }
) {
  const { uids, passwordColumnName } = {
    uids: ['email'],
    passwordColumnName: 'password',
    ...options,
  }
  const hashFactory = typeof hash === 'function' ? hash : () => hash.use()
  const invalidCredentials = () => new errors.E_INVALID_CREDENTIALS('Invalid user credentials')

  return function <Model extends NormalizeConstructor<typeof BaseModel>>(
    superclass: Model
  ): UserWithUserFinderClass<Model> {
    class UserWithUserFinder extends superclass {
      @beforeSave()
      static async hashPassword(user: any) {
        if (user.$dirty[passwordColumnName]) {
          user[passwordColumnName] = await hashFactory().make(user[passwordColumnName])
        }
      }

      /**
       * Override it to change how the user is looked up
       */
      static async findForAuth(this: any, columns: string[], value: string): Promise<any> {
        if (typeof value !== 'string') {
          return null
        }

        return this.query()
          .where((query: any) => columns.forEach((column) => query.orWhere(column, value)))
          .first()
      }

      /**
       * Takes the same time whether the user exists or not
       */
      static async verifyCredentials(this: any, uid: string, password: string): Promise<any> {
        if (!uid || !password || typeof uid !== 'string' || typeof password !== 'string') {
          throw invalidCredentials()
        }

        const user = await this.findForAuth(uids, uid)
        if (!user) {
          await hashFactory().make(password)
          throw invalidCredentials()
        }

        if (await user.verifyPassword(password)) {
          return user
        }

        throw invalidCredentials()
      }

      async verifyPassword(plainPassword: string): Promise<boolean> {
        const passwordHash = (this as any)[passwordColumnName]
        if (!passwordHash) {
          throw new RuntimeException(
            `Cannot verify password. The value for "${passwordColumnName}" column is undefined or null`
          )
        }

        return typeof plainPassword === 'string'
          ? hashFactory().verify(passwordHash, plainPassword)
          : false
      }

      /**
       * Throws a validation error when the password does not match
       */
      async validatePassword(plainPassword: string, passwordFieldName?: string): Promise<void> {
        if (!(await this.verifyPassword(plainPassword))) {
          const error = new Error('Validation Error')
          Object.defineProperty(error, 'code', { value: 'E_VALIDATION_ERROR' })
          Object.defineProperty(error, 'status', { value: 422 })
          Object.defineProperty(error, 'messages', {
            value: [
              {
                field: passwordFieldName ?? 'currentPassword',
                message: 'The current password is incorrect',
                rule: 'current_password',
              },
            ],
          })
          throw error
        }
      }
    }

    return UserWithUserFinder as any
  }
}
