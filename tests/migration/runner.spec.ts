import { test } from '@japa/runner'
import { setTimeout } from 'node:timers/promises'

import { createApp } from './app.ts'
import {
  E_MISSING_SCHEMA_FILES,
  E_UNABLE_ACQUIRE_LOCK,
  MigrationRunner,
  type MigratorOptions,
} from '../../src/migration/main.ts'

type App = Awaited<ReturnType<typeof createApp>>

async function run({ mongo, app }: App, options: MigratorOptions = { direction: 'up' }) {
  const runner = new MigrationRunner(mongo, app, options)
  await runner.run()
  return runner
}

const names = (runner: MigrationRunner) =>
  Object.keys(runner.migratedFiles).map((name) => name.split('/').pop())

const history = ({ mongo }: App) =>
  mongo.from('adonis_schema').orderBy('name').exec() as Promise<any[]>

test.group('Migration runner', (group) => {
  group.each.timeout(20_000)

  test('run the pending migrations in batches', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.migration('1_users', 'users')
    await app.migration('2_posts', 'posts')

    const events: string[] = []
    const first = new MigrationRunner(app.mongo, app.app, { direction: 'up' })
    assert.equal(first.status, 'pending')
    for (const event of ['start', 'acquire:lock', 'release:lock', 'end'] as const) {
      first.on(event, () => events.push(event))
    }
    first.on('migration:start', () => events.push('migration:start'))
    first.on('migration:completed', () => events.push('migration:completed'))
    await first.run()

    assert.isNull(first.error)
    assert.equal(first.status, 'completed')
    assert.deepEqual(names(first), ['1_users', '2_posts'])
    assert.deepEqual(events, [
      'start',
      'acquire:lock',
      'migration:start',
      'migration:completed',
      'migration:start',
      'migration:completed',
      'release:lock',
      'end',
    ])

    await app.migration('3_tags', 'tags')
    await run(app)
    assert.equal((await run(app)).status, 'skipped')

    const rows = await history(app)
    assert.deepEqual(
      rows.map(({ name, batch }) => [name, batch]),
      [
        ['database/mongo_migrations/1_users', 1],
        ['database/mongo_migrations/2_posts', 1],
        ['database/mongo_migrations/3_tags', 2],
      ]
    )
    assert.instanceOf(rows[0].migration_time, Date)
    assert.equal(await app.mongo.from('adonis_schema_lock').count(), 0)
  })

  test('rollback the latest batch, some steps, or a batch', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.migration('1_a', 'a')
    await run(app)
    await app.migration('2_b', 'b')
    await app.migration('3_c', 'c')
    await run(app)

    const step = await run(app, { direction: 'down', step: 1 })
    assert.deepEqual(names(step), ['3_c'])

    const latest = await run(app, { direction: 'down' })
    assert.deepEqual(names(latest), ['2_b'])

    await run(app)
    const all = await run(app, { direction: 'down', batch: 0 })
    assert.deepEqual(names(all), ['3_c', '2_b', '1_a'])
    assert.deepEqual(await history(app), [])
    assert.deepEqual(await app.collections(), ['adonis_schema', 'adonis_schema_lock'])
  })

  test('stop at the first failure and release the lock', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.migration('1_a', 'a')
    await app.migration('2_b', 'b', {
      up: `this.schema.createCollection('partial')
        this.defer(async () => { throw new Error('boom') })`,
      down: '',
    })
    await app.migration('3_c', 'c')

    const errors: string[] = []
    const runner = new MigrationRunner(app.mongo, app.app, { direction: 'up' })
    runner.on('migration:error', (file) => errors.push(file.file.name))
    await runner.run()

    assert.equal(runner.status, 'error')
    assert.equal(runner.error!.message, 'boom')
    assert.deepEqual(errors, ['database/mongo_migrations/2_b'])
    assert.deepEqual(
      Object.values(runner.migratedFiles).map(({ status }) => status),
      ['completed', 'error', 'pending']
    )
    assert.deepEqual(
      (await history(app)).map(({ name }) => name),
      ['database/mongo_migrations/1_a']
    )
    assert.include(await app.collections(), 'partial')
    assert.equal(await app.mongo.from('adonis_schema_lock').count(), 0)
  })

  test('reject a file that is not a migration', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.create('database/mongo_migrations/1_a.ts', 'export default class {}')

    assert.match((await run(app)).error!.message, /Invalid schema class/)
  })

  test('do not run while the lock is held, unless it has expired', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.migration('1_a', 'a')

    const lock = app.mongo.from('adonis_schema_lock')
    await lock.insert({ _id: 'migrations', owner: 'x', expires_at: new Date(Date.now() + 60_000) })

    const blocked = await run(app)
    assert.instanceOf(blocked.error, E_UNABLE_ACQUIRE_LOCK)
    assert.deepEqual(await history(app), [])
    assert.equal(await lock.clone().count(), 1)

    const unlocked = await run(app, { direction: 'up', disableLocks: true })
    assert.equal(unlocked.status, 'completed')

    await lock.clone().update({ expires_at: new Date(Date.now() - 1) })
    await app.migration('2_b', 'b')
    assert.equal((await run(app)).status, 'completed')
    assert.equal(await lock.clone().count(), 0)
  })

  test('renew the lock while a migration runs', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.migration('1_slow', 'a', {
      up: `await new Promise((resolve) => setTimeout(resolve, 1500))`,
      down: '',
    })

    const slow = run(app, { direction: 'up', lockTtl: 600 })
    await setTimeout(1100)
    const concurrent = await run(app)

    assert.instanceOf(concurrent.error, E_UNABLE_ACQUIRE_LOCK)
    assert.isNull((await slow).error)
  })

  test('stop when the lock has been taken over', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.migration('1_slow', 'a', {
      up: `await this.db.from('adonis_schema_lock').update({ owner: 'other' })
        await new Promise((resolve) => setTimeout(resolve, 500))`,
      down: '',
    })
    await app.migration('2_b', 'b')

    const runner = await run(app, { direction: 'up', lockTtl: 600 })
    assert.match(runner.error!.message, /taken by another process/)
    assert.notInclude(await app.collections(), 'b')
    assert.equal(await app.mongo.from('adonis_schema_lock').count(), 1)
  })

  test('list the migrations and report the missing files', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.migration('1_a', 'a')
    await run(app)
    await app.mongo
      .from('adonis_schema')
      .insert({ name: 'database/mongo_migrations/0_gone', batch: 1, migration_time: new Date() })
    await app.migration('2_b', 'b')

    const list = await new MigrationRunner(app.mongo, app.app, { direction: 'up' }).getList()
    assert.deepEqual(
      list.map(({ name, status, batch }) => [name.split('/').pop(), status, batch]),
      [
        ['1_a', 'migrated', 1],
        ['2_b', 'pending', undefined],
        ['0_gone', 'corrupt', 1],
      ]
    )

    const rollback = await run(app, { direction: 'down' })
    assert.instanceOf(rollback.error, E_MISSING_SCHEMA_FILES)
    assert.include(await app.collections(), 'a')
  })

  test('use the config of the connection', async (context) => {
    const { assert } = context
    const app = await createApp(context, {
      connection: {
        migrations: {
          paths: ['./first', './second'],
          collectionName: 'history',
          naturalSort: true,
        },
      },
    })
    const source = (collection: string) =>
      `import { BaseSchema } from '${new URL('../../src/schema/main.ts', import.meta.url).href}'
      export default class extends BaseSchema {
        async up() { this.schema.createCollection('${collection}') }
      }`
    await app.create('first/10_b.ts', source('b'))
    await app.create('first/2_a.ts', source('a'))
    await app.create('second/1_c.ts', source('c'))

    const runner = await run(app)
    assert.isNull(runner.error)
    assert.deepEqual(names(runner), ['2_a', '10_b', '1_c'])
    assert.include(await app.collections(), 'history')
    assert.notInclude(await app.collections(), 'adonis_schema')
  })

  test('disable the rollbacks in production', async (context) => {
    const { assert } = context
    const app = await createApp(context, {
      env: 'production',
      connection: { migrations: { disableRollbacksInProduction: true } },
    })

    const runner = await run(app, { direction: 'down' })
    assert.isTrue(runner.isInProduction)
    assert.match(runner.error!.message, /Rollback in production/)
  })
})
