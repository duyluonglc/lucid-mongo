import type { ObjectId } from 'mongodb'
import { Hash } from '@adonisjs/core/hash'
import { compose } from '@adonisjs/core/helpers'
import { Scrypt } from '@adonisjs/core/hash/drivers/scrypt'

import { BaseModel, column } from '../../src/orm/main.ts'
import {
  DbAccessTokensProvider,
  DbRememberMeTokensProvider,
  withAuthFinder,
} from '../../src/integrations/auth/main.ts'

export const hash = new Hash(new Scrypt({ cost: 1024 }))

const AuthFinder = withAuthFinder(() => hash, { uids: ['email', 'username'] })

export class User extends compose(BaseModel, AuthFinder) {
  static accessTokens = DbAccessTokensProvider.forModel(User)
  static rememberMeTokens = DbRememberMeTokensProvider.forModel(User)

  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare email: string

  @column()
  declare username: string

  @column({ serializeAs: null })
  declare password: string
}

/**
 * The primary key is a number assigned by the application
 */
export class Member extends BaseModel {
  static override selfAssignPrimaryKey = true
  static accessTokens = DbAccessTokensProvider.forModel(Member, {
    table: 'member_tokens',
    prefix: 'mem_',
    type: 'member',
    expiresIn: '1 hour',
  })

  @column({ isPrimary: true })
  declare id: number
}
