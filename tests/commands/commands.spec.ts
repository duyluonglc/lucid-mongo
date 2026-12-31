import { test } from '@japa/runner'
import { ListLoader } from '@adonisjs/core/ace'

import { createApp } from '../migration/app.ts'
import MongoSeed from '../../commands/mongo_seed.ts'
import MongoWipe from '../../commands/mongo_wipe.ts'
import MongoFresh from '../../commands/mongo_fresh.ts'
import MongoReset from '../../commands/mongo_reset.ts'
import MongoStatus from '../../commands/mongo_status.ts'
import MongoMigrate from '../../commands/mongo_migrate.ts'
import MongoRefresh from '../../commands/mongo_refresh.ts'
import MongoRollback from '../../commands/mongo_rollback.ts'
import MongoTruncate from '../../commands/mongo_truncate.ts'
import MakeMongoModel from '../../commands/make_mongo_model.ts'
import MakeMongoSeeder from '../../commands/make_mongo_seeder.ts'
import MakeMongoFactory from '../../commands/make_mongo_factory.ts'
import MakeMongoMigration from '../../commands/make_mongo_migration.ts'

const COMMANDS = [
  MongoSeed,
  MongoWipe,
  MongoFresh,
  MongoReset,
  MongoStatus,
  MongoMigrate,
  MongoRefresh,
  MongoRollback,
  MongoTruncate,
  MakeMongoModel,
  MakeMongoSeeder,
  MakeMongoFactory,
  MakeMongoMigration,
]

async function setup(context: any, options?: Parameters<typeof createApp>[1]) {
  const app = await createApp(context, options)
  const ace = await app.app.container.make('ace')
  ace.addLoader(new ListLoader(COMMANDS))
  await ace.boot()
  ace.ui.switchMode('raw')

  const exec = async (command: string, args: string[] = []) => {
    const result = await ace.exec(command, args)
    return result
  }

  const logs = () => ace.ui.logger.getLogs().map(({ message }) => message)
  const history = async () =>
    (await app.mongo.from('adonis_schema').orderBy('name').pluck<string>('name')).map((name) =>
      name.split('/').pop()
    )

  return { ...app, ace, exec, logs, history }
}

test.group('Commands', (group) => {
  group.each.timeout(20_000)

  test('migrate, show the status and rollback', async (context) => {
    const { assert } = context
    const app = await setup(context)
    await app.migration('1_a', 'a')

    assert.equal((await app.exec('mongo:migrate')).exitCode, 0)
    await app.migration('2_b', 'b')
    assert.equal((await app.exec('mongo:migrate')).exitCode, 0)
    assert.deepEqual(await app.history(), ['1_a', '2_b'])

    await app.migration('3_c', 'c')
    const status = await app.exec('mongo:status')
    assert.equal(status.exitCode, 0)
    const output = app.logs().join('\n')
    assert.match(output, /1_a\|completed\|1/)
    assert.match(output, /3_c\|pending\|NA/)

    await app.exec('mongo:rollback')
    assert.deepEqual(await app.history(), ['1_a'])
    await app.exec('mongo:migrate')
    await app.exec('mongo:rollback', ['--batch=0', '--step=1'])
    assert.lengthOf(await app.history(), 2)
    await app.exec('mongo:reset')
    assert.deepEqual(await app.history(), [])

    await app.exec('mongo:rollback')
    assert.include(app.logs().join('\n'), 'Already at latest batch')
  })

  test('fail when a migration fails', async (context) => {
    const { assert } = context
    const app = await setup(context)
    await app.migration('1_a', 'a', { up: `throw new Error('boom')`, down: '' })

    const command = await app.exec('mongo:migrate')
    assert.equal(command.exitCode, 1)
    const output = app.logs().join('\n')
    assert.include(output, 'boom')
    assert.include(output, 'not atomic')
  })

  test('refresh and seed', async (context) => {
    const { assert } = context
    const app = await setup(context)
    await app.migration('1_a', 'a')
    await app.exec('mongo:migrate')
    await app.migration('2_b', 'b')
    await app.exec('mongo:migrate')
    await app.seeder('users', `await this.client.from('users').insert({})`)

    const step = await app.exec('mongo:refresh', ['--step=1'])
    assert.equal(step.exitCode, 0)
    const batches = await app.mongo.from('adonis_schema').orderBy('name').pluck('batch')
    assert.deepEqual(batches, [1, 2])
    assert.equal(await app.mongo.from('users').count(), 0)

    const all = await app.exec('mongo:refresh', ['--seed'])
    assert.equal(all.exitCode, 0)
    assert.deepEqual(await app.mongo.from('adonis_schema').pluck('batch'), [1, 1])
    assert.equal(await app.mongo.from('users').count(), 1)
  })

  test('fresh, truncate and wipe', async (context) => {
    const { assert } = context
    const app = await setup(context)
    await app.migration('1_a', 'a')
    await app.seeder('users', `await this.client.from('users').insert({})`)
    await app.mongo.from('stray').insert({})

    assert.equal((await app.exec('mongo:fresh', ['--seed'])).exitCode, 0)
    assert.deepEqual(await app.collections(), ['a', 'adonis_schema', 'adonis_schema_lock', 'users'])

    assert.equal((await app.exec('mongo:truncate')).exitCode, 0)
    assert.equal(await app.mongo.from('users').count(), 0)
    assert.deepEqual(await app.history(), ['1_a'])

    assert.equal((await app.exec('mongo:wipe')).exitCode, 0)
    assert.deepEqual(await app.collections(), [])
  })

  test('run the chosen seeders', async (context) => {
    const { assert } = context
    const app = await setup(context)
    await app.seeder('a', `await this.client.from('seeds').insert({ name: 'a' })`)
    await app.seeder('b', `await this.client.from('seeds').insert({ name: 'b' })`)
    await app.seeder('c', `throw new Error('boom')`)

    const chosen = await app.exec('mongo:seed', ['--files', './database/mongo_seeders/b.ts'])
    assert.equal(chosen.exitCode, 0)
    assert.deepEqual(await app.mongo.from('seeds').pluck('name'), ['b'])

    app.ace.prompt.trap('Select files to run').chooseOptions([0])
    const interactive = await app.exec('mongo:seed', ['--interactive'])
    assert.equal(interactive.exitCode, 0)
    assert.equal(await app.mongo.from('seeds').count(), 2)

    assert.equal((await app.exec('mongo:seed')).exitCode, 1)
    assert.equal((await app.exec('mongo:seed', ['--files', 'missing'])).exitCode, 1)
  })

  test('ask before changing a production database', async (context) => {
    const { assert } = context
    const app = await setup(context, { env: 'production' })
    await app.migration('1_a', 'a')
    const question = 'You are in production environment. Want to continue?'

    for (const command of ['mongo:migrate', 'mongo:wipe', 'mongo:fresh', 'mongo:refresh']) {
      app.ace.prompt.trap(question).reject()
      await app.exec(command)
    }
    assert.deepEqual(await app.collections(), [])

    app.ace.prompt.trap(question).accept()
    await app.exec('mongo:fresh')
    assert.deepEqual(await app.history(), ['1_a'])

    await app.exec('mongo:wipe', ['--force'])
    assert.deepEqual(await app.collections(), [])
  })

  test('reject an unknown connection', async (context) => {
    const { assert } = context
    const app = await setup(context)

    for (const command of ['mongo:migrate', 'mongo:status', 'mongo:seed', 'mongo:wipe']) {
      assert.equal((await app.exec(command, ['--connection=nope'])).exitCode, 1)
    }
  })

  test('generate the files', async (context) => {
    const { assert, fs } = context
    const app = await setup(context)
    const file = (path: string) => `${app.folder}/${path}`

    const model = await app.exec('make:mongo-model', ['user', '-m', '-f'])
    assert.equal(model.exitCode, 0)
    await assert.fileContains(file('app/models/user.ts'), [
      `import { BaseModel, column } from 'lucid-mongo/orm'`,
      'export default class User extends BaseModel',
    ])
    await assert.fileContains(file('database/mongo_factories/user_factory.ts'), [
      `import factory from 'lucid-mongo/factories'`,
      `import User from '#models/user'`,
      'export const UserFactory = factory',
    ])

    await app.exec('make:mongo-seeder', ['user'])
    await assert.fileContains(
      file('database/mongo_seeders/user_seeder.ts'),
      `import { BaseSeeder } from 'lucid-mongo/seeders'`
    )

    await app.exec('make:mongo-migration', ['add_age_to_users'])
    await app.exec('make:mongo-migration', ['posts', '--alter'])

    const { readdir } = await import('node:fs/promises')
    const files = await readdir(new URL(file('database/mongo_migrations'), fs.baseUrl))
    const find = (suffix: string) =>
      file(`database/mongo_migrations/${files.find((name) => name.endsWith(suffix))}`)

    await assert.fileContains(find('_create_users_collection.ts'), [
      `import { BaseSchema } from 'lucid-mongo/schema'`,
      `'users'`,
      'createCollection',
    ])
    await assert.fileContains(find('_alter_users_collection.ts'), 'alterCollection')
    await assert.fileContains(find('_alter_posts_collection.ts'), 'alterCollection')
  })
})
