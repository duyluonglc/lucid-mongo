# Sessions, cache, locks and rate limits

MongoDB stores for `@adonisjs/session`, `@adonisjs/cache`, `@adonisjs/lock` and `@adonisjs/limiter`.
Install and configure the package you need first. Each store has its own import, so only that package
is required.

Every store takes `connectionName` (a connection of `config/mongodb.ts`, the primary one by default) and
`collection`. None of them needs a replica set.

## Sessions

```ts
// config/session.ts
import env from '#start/env'
import { defineConfig } from '@adonisjs/session'
import { mongoSessionStore } from 'lucid-mongo/stores/session'

export default defineConfig({
  age: '2 hours',
  store: env.get('SESSION_DRIVER'),
  stores: {
    mongodb: mongoSessionStore(),
  },
})
```

Set `SESSION_DRIVER=mongodb` and allow that value in `start/env.ts`. The store supports tagging
(`session.tag`, `SessionCollection.tagged`). Use `encrypt: true` to encrypt the data instead of only
signing it.

## Cache

The driver is a second level (L2) layer of a cache store.

```ts
// config/cache.ts
import { defineConfig, drivers, store } from '@adonisjs/cache'
import { mongoCacheDriver } from 'lucid-mongo/stores/cache'

export default defineConfig({
  default: 'mongodb',
  stores: {
    mongodb: store()
      .useL1Layer(drivers.memory())
      .useL2Layer(mongoCacheDriver()),
  },
})
```

The keys start with `prefix`, which is `bentocache` by default. Clearing a store or a namespace removes
the keys under its prefix only.

## Locks

```ts
// config/lock.ts
import { defineConfig } from '@adonisjs/lock'
import { mongoLockStore } from 'lucid-mongo/stores/lock'

export default defineConfig({
  default: 'mongodb',
  stores: {
    mongodb: mongoLockStore(),
  },
})
```

An expired lock can not be released or extended by its owner: both throw `E_LOCK_NOT_OWNED`, like with
the Redis store.

## Rate limits

```ts
// config/limiter.ts
import { defineConfig } from '@adonisjs/limiter'
import { mongoLimiterStore } from 'lucid-mongo/stores/limiter'

export default defineConfig({
  default: 'mongodb',
  stores: {
    mongodb: mongoLimiterStore(),
  },
})
```

It also takes `keyPrefix` (`rlflx` by default) and `execEvenly`. `clear()` removes the keys under the
prefix of the store.

## Collections and indexes

| Store | Collection | Indexes |
| --- | --- | --- |
| session | `sessions` | TTL on `expires_at`, `user_id` |
| cache | `cache` | TTL on `expires_at` |
| lock | `locks` | TTL on `expires_at` |
| limiter | `rate_limits` | TTL on `expire`, unique on `key` |

- The indexes are created before the first write. The database user needs the right to create them.
- MongoDB removes expired documents about once a minute. The stores check the expiration themselves, so
  an expired value is never returned.
- Use one collection per store.
- If you drop a collection while the application runs (`mongo:fresh` for example), restart it so that
  the indexes are created again. The limiter needs its unique index to count parallel requests.
