# Auth

`lucid-mongo/auth` gives the AdonisJS auth guards (`@adonisjs/auth` 10) what they need. Install and
configure that package first.

## Model

```ts
// app/models/user.ts
import { compose } from '@adonisjs/core/helpers'
import hash from '@adonisjs/core/services/hash'
import type { ObjectId } from 'mongodb'
import { BaseModel, column } from 'lucid-mongo/orm'
import { withAuthFinder, DbAccessTokensProvider, DbRememberMeTokensProvider } from 'lucid-mongo/auth'

const AuthFinder = withAuthFinder(() => hash.use('scrypt'), { uids: ['email'], passwordColumnName: 'password' })

export default class User extends compose(BaseModel, AuthFinder) {
  static accessTokens = DbAccessTokensProvider.forModel(User)
  static rememberMeTokens = DbRememberMeTokensProvider.forModel(User)

  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare email: string

  @column({ serializeAs: null })
  declare password: string
}
```

`withAuthFinder` takes a function returning a hasher of `config/hash.ts`. It hashes the password on `save()` and `create()`. Query updates do not
call hooks, so they store the value as given.

```ts
const user = await User.verifyCredentials(email, password) // E_INVALID_CREDENTIALS
await user.verifyPassword(password) // boolean
await user.validatePassword(password, 'currentPassword') // validation error
```

Override `static findForAuth(uids, value)` to change how users are found.

## Guards

Keep the guards you need.

```ts
// config/auth.ts
import { defineConfig } from '@adonisjs/auth'
import { sessionGuard } from '@adonisjs/auth/session'
import { tokensGuard } from '@adonisjs/auth/access_tokens'
import { basicAuthGuard } from '@adonisjs/auth/basic_auth'
import { sessionUserProvider, tokensUserProvider, basicAuthUserProvider } from 'lucid-mongo/auth'

const model = () => import('#models/user')

export default defineConfig({
  default: 'web',
  guards: {
    web: sessionGuard({
      useRememberMeTokens: true,
      provider: sessionUserProvider({ model }),
    }),
    api: tokensGuard({
      provider: tokensUserProvider({ tokens: 'accessTokens', model }),
    }),
    basic: basicAuthGuard({
      provider: basicAuthUserProvider({ model }),
    }),
  },
})
```

Controllers use `auth.use('web').login(user)` and `auth.authenticate()` as usual.

## Access tokens

```ts
const user = await User.findByOrFail('email', 'virk@adonisjs.com')

const token = await User.accessTokens.create(user, ['posts:read'], {
  name: 'cli',
  expiresIn: '30 days',
})
token.value!.release() // shown once

await User.accessTokens.all(user)
await User.accessTokens.find(user, token.identifier)
await User.accessTokens.delete(user, token.identifier)
await User.accessTokens.deleteAll(user)
```

Options of `forModel`:

| Option | Default |
| --- | --- |
| `collection` | `auth_access_tokens` |
| `expiresIn` | no expiry |
| `prefix` | `oat_` |
| `type` | `auth_token` |
| `tokenSecretLength` | 40 |

Remember me tokens use `remember_me_tokens`, with `collection` and `tokenSecretLength`.

## Indexes

Create them once, in a [migration](migrations.md) (`this.defer(() => User.accessTokens.ensureIndexes())`)
or a startup script. They include a TTL index that removes expired
tokens.

```ts
await User.accessTokens.ensureIndexes()
await User.rememberMeTokens.ensureIndexes()
```
