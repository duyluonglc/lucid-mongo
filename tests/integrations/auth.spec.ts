import { test } from '@japa/runner'
import { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'
import { Secret } from '@adonisjs/core/helpers'
import type { HttpContext } from '@adonisjs/core/http'
import { errors } from '@adonisjs/auth'
import { basicAuthGuard } from '@adonisjs/auth/basic_auth'
import { tokensGuard } from '@adonisjs/auth/access_tokens'
import { sessionGuard } from '@adonisjs/auth/session'
import { HttpContextFactory } from '@adonisjs/core/factories/http'
import { SessionMiddlewareFactory } from '@adonisjs/session/factories'

import { createApp } from './app.ts'
import { hash, Member, User } from './auth_models.ts'
import {
  basicAuthUserProvider,
  sessionUserProvider,
  tokensUserProvider,
} from '../../src/integrations/auth/main.ts'

const userModel = async () => ({ default: User })
const memberModel = async () => ({ default: Member })

async function setup(context: Pick<TestContext, 'cleanup'>) {
  const { app, mongo } = await createApp(context)
  User.useDatabase(mongo)
  Member.useDatabase(mongo)

  const user = await User.create({
    email: 'virk@adonisjs.com',
    username: 'virk',
    password: 'secret',
  })

  return { app, mongo, user }
}

function bearer(token: string) {
  const ctx = new HttpContextFactory().create()
  ctx.request.request.headers.authorization = `Bearer ${token}`
  return ctx
}

/**
 * Request that sends back the remember me cookie of a previous response
 */
function withRememberCookie(previous: HttpContext) {
  const ctx = new HttpContextFactory().create()
  const cookies = [previous.response.getHeader('set-cookie')].flat() as string[]
  ctx.request.request.headers.cookie = cookies
    .map((cookie) => cookie.split(';')[0])
    .filter((cookie) => cookie.startsWith('remember_web'))
    .join('; ')
  return ctx
}

test.group('Auth finder', () => {
  test('hash the password when it changes', async ({ assert, cleanup }) => {
    const { user } = await setup({ cleanup })
    assert.notEqual(user.password, 'secret')
    assert.isTrue(await hash.verify(user.password, 'secret'))

    const hashed = user.password
    await user.merge({ email: 'other@adonisjs.com' }).save()
    assert.equal(user.password, hashed)

    await user.merge({ password: 'new-secret' }).save()
    assert.isTrue(await hash.verify(user.password, 'new-secret'))
  })

  test('verify credentials with any of the uids', async ({ assert, cleanup }) => {
    const { user } = await setup({ cleanup })

    const byEmail = await User.verifyCredentials('virk@adonisjs.com', 'secret')
    const byName = await User.verifyCredentials('virk', 'secret')
    assert.equal(byEmail.id.toString(), user.id.toString())
    assert.equal(byName.email, user.email)
  })

  test('reject invalid credentials', async ({ assert, cleanup }) => {
    await setup({ cleanup })

    for (const [uid, password] of [
      ['virk', 'wrong'],
      ['unknown', 'secret'],
      ['', 'secret'],
      ['virk', ''],
      [{ $ne: null }, 'secret'],
      ['virk', { $ne: null }],
    ] as any[]) {
      await assert.rejects(
        () => User.verifyCredentials(uid, password),
        errors.E_INVALID_CREDENTIALS
      )
    }

    assert.isNull(await User.findForAuth(['email'], { $ne: null } as any))
  })

  test('validate the password of a user', async ({ assert, cleanup }) => {
    const { user } = await setup({ cleanup })
    await user.validatePassword('secret')
    assert.isFalse(await user.verifyPassword(12 as any))

    const error = await user.validatePassword('wrong', 'password').catch((e) => e)
    assert.equal(error.code, 'E_VALIDATION_ERROR')
    assert.equal(error.messages[0].field, 'password')

    await assert.rejects(async () => new User().verifyPassword('secret'), /undefined or null/)
  })
})

test.group('Access tokens provider', () => {
  test('create, find, list and delete tokens', async ({ assert, cleanup }) => {
    const { mongo, user } = await setup({ cleanup })
    const tokens = User.accessTokens

    const first = await tokens.create(user, ['read'], { name: 'cli' })
    const second = await tokens.create(user)
    assert.isString(first.identifier)
    assert.equal(first.tokenableId, user.id.toString())
    assert.match(first.value!.release(), /^oat_/)

    const [stored] = await mongo.from('auth_access_tokens').where('name', 'cli')
    assert.instanceOf(stored.tokenable_id, ObjectId)
    assert.deepEqual(stored.abilities, ['read'])
    assert.notInclude(JSON.stringify(stored), first.value!.release())

    const found = await tokens.find(user, first.identifier)
    assert.equal(found!.name, 'cli')
    assert.isFalse(found!.allows('write'))
    assert.isNull(await tokens.find(user, 'invalid'))
    assert.isNull(await tokens.find(user, { $ne: null } as any))

    await tokens.verify(new Secret(first.value!.release()))
    const all = await tokens.all(user)
    assert.deepEqual(
      all.map((token) => token.identifier),
      [first.identifier, second.identifier]
    )

    assert.equal(await tokens.delete(user, first.identifier), 1)
    assert.equal(await tokens.delete(user, 'invalid'), 0)
    assert.equal(await tokens.deleteAll(user), 1)
  })

  test('verify and invalidate tokens', async ({ assert, cleanup }) => {
    const { user } = await setup({ cleanup })
    const tokens = User.accessTokens
    const token = await tokens.create(user)
    const value = token.value!.release()

    const verified = await tokens.verify(new Secret(value))
    assert.equal(verified!.tokenableId, user.id.toString())
    assert.instanceOf(verified!.lastUsedAt, Date)

    assert.isNull(await tokens.verify(new Secret('oat_invalid')))
    assert.isNull(await tokens.verify(new Secret(`${value}a`)))
    const [id] = value.replace('oat_', '').split('.')
    const forged = `oat_${id}.${Buffer.from('wrong').toString('base64url')}`
    assert.isFalse(await tokens.invalidate(new Secret(forged)), 'the secret is checked')
    assert.isTrue(await tokens.invalidate(new Secret(value)))
    assert.isFalse(await tokens.invalidate(new Secret(value)))
    assert.isNull(await tokens.verify(new Secret(value)))
  })

  test('do not mark a token as used when the secret is wrong', async ({ assert, cleanup }) => {
    const { user } = await setup({ cleanup })
    const token = await User.accessTokens.create(user)
    const [identifier] = token.value!.release().split('.')

    assert.isNull(await User.accessTokens.verify(new Secret(`${identifier}.d3Jvbmc`)))
    const found = await User.accessTokens.find(user, token.identifier)
    assert.isNull(found!.lastUsedAt)
  })

  test('reject expired tokens and keep the type of the key', async ({ assert, cleanup }) => {
    const { mongo } = await setup({ cleanup })
    const member = await Member.create({ id: 10 })

    const token = await Member.accessTokens.create(member)
    assert.equal(token.tokenableId, 10)
    assert.isAbove(token.expiresAt!.getTime(), Date.now())

    const [stored] = await mongo.from('member_tokens')
    assert.strictEqual(stored.tokenable_id, 10)
    assert.equal(stored.type, 'member')
    assert.isNotNull(await Member.accessTokens.verify(new Secret(token.value!.release())))

    await mongo.from('member_tokens').update({ expires_at: new Date(Date.now() - 1000) })
    assert.isNull(await Member.accessTokens.verify(new Secret(token.value!.release())))
  })

  test('reject users that are not saved or of another model', async ({ assert, cleanup }) => {
    const { user } = await setup({ cleanup })
    await assert.rejects(() => User.accessTokens.create(new User()), /undefined or null/)
    await assert.rejects(() => Member.accessTokens.create(user as any), /instance of/)
  })

  test('use the transaction of the user', async ({ assert, cleanup }) => {
    const { mongo, user } = await setup({ cleanup })
    await User.accessTokens.ensureIndexes()

    const trx = await mongo.transaction()
    user.useTransaction(trx)
    await User.accessTokens.create(user)
    assert.lengthOf(await User.accessTokens.all(user), 1)
    await trx.rollback()

    assert.lengthOf(await User.accessTokens.all(user), 0)
  })

  test('create the indexes', async ({ assert, cleanup }) => {
    const { mongo } = await setup({ cleanup })
    await User.accessTokens.ensureIndexes()
    await User.rememberMeTokens.ensureIndexes()

    for (const name of ['auth_access_tokens', 'remember_me_tokens']) {
      const indexes = await mongo.collection(name).indexes()
      assert.deepEqual(
        indexes.map((index) => Object.keys(index.key)[0]),
        ['_id', 'tokenable_id', 'hash', 'expires_at']
      )
      assert.equal(indexes[3].expireAfterSeconds, 0)
    }
  })
})

test.group('Remember me tokens provider', () => {
  test('create, verify and recycle tokens', async ({ assert, cleanup }) => {
    const { mongo, user } = await setup({ cleanup })
    const tokens = User.rememberMeTokens
    const token = await tokens.create(user, '2 days')
    const value = token.value!.release()

    const [stored] = await mongo.from('remember_me_tokens')
    assert.instanceOf(stored.tokenable_id, ObjectId)

    const verified = await tokens.verify(new Secret(value))
    assert.equal(verified!.identifier, token.identifier)
    assert.equal(verified!.tokenableId, user.id.toString())
    assert.isNotNull(await tokens.find(user, token.identifier))
    assert.isNull(await tokens.verify(new Secret('invalid')))
    assert.isNull(await tokens.verify(new Secret(`${value}a`)))

    const recycled = await tokens.recycle(user, token.identifier, '2 days')
    assert.isNull(await tokens.verify(new Secret(value)))
    assert.deepEqual(
      (await tokens.all(user)).map((item) => item.identifier),
      [recycled.identifier]
    )

    await mongo.from('remember_me_tokens').update({ expires_at: new Date(Date.now() - 1000) })
    assert.isNull(await tokens.verify(new Secret(recycled.value!.release())))
    assert.equal(await tokens.delete(user, recycled.identifier), 1)
  })
})

test.group('Guards', () => {
  test('login and authenticate with a session', async ({ assert, cleanup }) => {
    const { app, user } = await setup({ cleanup })
    const provider = sessionUserProvider({ model: userModel })
    const createGuard = await sessionGuard({ useRememberMeTokens: true, provider }).resolver(
      'web',
      app
    )
    const sessionMiddleware = await new SessionMiddlewareFactory().create()

    const loginCtx = new HttpContextFactory().create()
    let sessionUserId: unknown
    await sessionMiddleware.handle(loginCtx, async () => {
      await createGuard(loginCtx).login(user, true)
      sessionUserId = loginCtx.session.get('auth_web')
    })
    assert.strictEqual(sessionUserId, user.id.toString())

    const ctx = new HttpContextFactory().create()
    await sessionMiddleware.handle(ctx, async () => {
      ctx.session.put('auth_web', sessionUserId as string)
      const authenticated = await createGuard(ctx).authenticate()
      assert.instanceOf(authenticated, User)
      assert.equal(authenticated.email, user.email)
    })

    /**
     * Without a session, the remember me cookie is used. The token is recycled.
     */
    const [before] = await User.rememberMeTokens.all(user)
    const rememberCtx = withRememberCookie(loginCtx)
    await sessionMiddleware.handle(rememberCtx, async () => {
      const guard = createGuard(rememberCtx)
      const authenticated = await guard.authenticate()
      assert.equal(authenticated.email, user.email)
      assert.isTrue(guard.viaRemember)
    })

    const [after] = await User.rememberMeTokens.all(user)
    assert.notEqual(after.identifier, before.identifier)

    const logoutCtx = withRememberCookie(rememberCtx)
    await sessionMiddleware.handle(logoutCtx, async () => {
      const guard = createGuard(logoutCtx)
      logoutCtx.session.put('auth_web', sessionUserId as string)
      await guard.authenticate()
      await guard.logout()
    })
    assert.lengthOf(await User.rememberMeTokens.all(user), 0)
  })

  test('reject a session with an invalid user id', async ({ assert, cleanup }) => {
    const { app } = await setup({ cleanup })
    const provider = sessionUserProvider({ model: userModel })
    assert.isNull(await provider.findById('invalid'))
    assert.isNull(await provider.findById(new ObjectId().toString()))
    assert.isNull(await provider.findById({ $ne: null } as any))

    const createGuard = await sessionGuard({ useRememberMeTokens: false, provider }).resolver(
      'web',
      app
    )
    const sessionMiddleware = await new SessionMiddlewareFactory().create()
    const ctx = new HttpContextFactory().create()
    await sessionMiddleware.handle(ctx, async () => {
      ctx.session.put('auth_web', 'invalid')
      assert.isFalse(await createGuard(ctx).check())
    })
  })

  test('authenticate with an access token', async ({ assert, cleanup }) => {
    const { app, user } = await setup({ cleanup })
    const provider = tokensUserProvider({ tokens: 'accessTokens', model: userModel })
    const createGuard = await tokensGuard({ provider }).resolver('api', app)

    const token = await createGuard(new HttpContextFactory().create()).createToken(user)
    const guard = createGuard(bearer(token.value!.release()))
    const authenticated = await guard.authenticate()
    assert.instanceOf(authenticated, User)
    assert.equal(authenticated.currentAccessToken.identifier, token.identifier)

    await guard.invalidateToken()
    await assert.rejects(() => createGuard(bearer(token.value!.release())).authenticate())
  })

  test('authenticate a numeric id with an access token', async ({ assert, cleanup }) => {
    const { app } = await setup({ cleanup })
    const member = await Member.create({ id: 5 })
    const provider = tokensUserProvider({ tokens: 'accessTokens', model: memberModel })
    const createGuard = await tokensGuard({ provider }).resolver('members', app)

    const token = await provider.createToken(member)
    const authenticated = await createGuard(bearer(token.value!.release())).authenticate()
    assert.equal(authenticated.id, 5)
  })

  test('authenticate with basic auth', async ({ assert, cleanup }) => {
    const { app, user } = await setup({ cleanup })
    const provider = basicAuthUserProvider({ model: userModel })
    const createGuard = await basicAuthGuard({ provider }).resolver('basic', app)
    const request = (credentials: string) => {
      const ctx = new HttpContextFactory().create()
      ctx.request.request.headers.authorization = `Basic ${Buffer.from(credentials).toString('base64')}`
      return createGuard(ctx)
    }

    const authenticated = await request(`${user.email}:secret`).authenticate()
    assert.equal(authenticated.email, user.email)
    await assert.rejects(() => request(`${user.email}:wrong`).authenticate())
  })
})
