import { test } from '@japa/runner'
import * as cache from '@adonisjs/cache'
import * as limiter from '@adonisjs/limiter'
import * as lock from '@adonisjs/lock'
import * as session from '@adonisjs/session'

import { mongoCacheDriver } from '../../src/stores/cache.ts'
import { mongoLimiterStore } from '../../src/stores/limiter.ts'
import { mongoLockStore } from '../../src/stores/lock.ts'
import { mongoSessionStore } from '../../src/stores/session.ts'

/**
 * Checked by "tsc"
 */
test.group('Stores types', () => {
  test('fit the config of their package', ({ expectTypeOf }) => {
    const sessionConfig = session.defineConfig({
      store: 'mongodb',
      stores: { mongodb: mongoSessionStore(), cookie: session.stores.cookie() },
    })
    const cacheConfig = cache.defineConfig({
      default: 'mongodb',
      stores: { mongodb: cache.store().useL2Layer(mongoCacheDriver({ prefix: 'app' })) },
    })
    const lockConfig = lock.defineConfig({
      default: 'mongodb',
      stores: { mongodb: mongoLockStore(), memory: lock.stores.memory() },
    })
    const limiterConfig = limiter.defineConfig({
      default: 'mongodb',
      stores: {
        mongodb: mongoLimiterStore({ keyPrefix: 'api' }),
        memory: limiter.stores.memory({}),
      },
    })

    expectTypeOf(sessionConfig).toHaveProperty('resolver')
    expectTypeOf(cacheConfig.default).toEqualTypeOf<'mongodb'>()
    expectTypeOf(lockConfig.default).toEqualTypeOf<'mongodb' | 'memory'>()
    expectTypeOf(limiterConfig).toHaveProperty('resolver')
  })

  test('reject unknown options', () => {
    // @ts-expect-error
    mongoSessionStore({ tableName: 'sessions' })
    // @ts-expect-error
    mongoCacheDriver({ tableName: 'cache' })
    // @ts-expect-error
    mongoLockStore({ collection: 1 })
    // @ts-expect-error
    mongoLimiterStore({ requests: 1 })
  })
})
