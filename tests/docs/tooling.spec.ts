/*
 * Runs the main examples of "migrations.md" and "factories.md"
 */
import { test } from '@japa/runner'
import { ListLoader } from '@adonisjs/core/ace'
import type { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import { createApp } from '../migration/app.ts'
import { createTestDatabase, MONGO_URL } from '../helpers.ts'
import { BaseSchema, type SchemaBuilder } from '../../src/schema/main.ts'
import { Factory } from '../../src/factories/main.ts'
import { MongoDatabase } from '../../src/database/main.ts'
import MongoSeed from '../../commands/mongo_seed.ts'
import MakeMongoMigration from '../../commands/make_mongo_migration.ts'
import { BaseModel, column, hasMany, manyToMany } from '../../src/orm/main.ts'
import type { HasMany, ManyToMany } from '../../src/types/relations.ts'

async function olderThan(version: number) {
  const mongo = new MongoDatabase(
    { connection: 'primary', connections: { primary: { url: MONGO_URL } } },
    { async emit() {} }
  )
  const [major] = await mongo.connection().serverVersion()
  await mongo.close()
  return major < version
}

function migrator({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const { mongo } = createTestDatabase({ cleanup })
  const client = mongo.connection().queryClient

  const migrate = async (callback: (schema: SchemaBuilder) => void) => {
    class Migration extends BaseSchema {
      override async up() {
        callback(this.schema)
      }
    }
    await new Migration(client).execUp()
  }

  return { mongo, client, migrate }
}

test.group('Docs | migrations', () => {
  test('create and alter a collection', async ({ assert, cleanup }) => {
    const { mongo, migrate } = migrator({ cleanup })

    await migrate((schema) => {
      schema.createCollection('users', (users) => {
        users.string('name').maxLength(100)
        users.string('full_name').maxLength(100)
        users.int('age').min(0).nullable()
        users.date('created_at')
      })
      schema.createCollection('orders', (orders) => {
        orders.enum('status', ['new', 'paid']).required()
        orders.array('tags', (items) => items.string().maxLength(20)).max(10)
        orders.object('address', (address) => {
          address.string('city').required()
          address.additionalProperties(false)
        })
        orders.additionalProperties(false)
        orders.validation({ level: 'moderate', action: 'error' })
      })
      schema.createCollection('places', (places) => {
        places.index('name')
        places.index({ city: 1, rating: -1 }, { name: 'city_rating' })
        places.unique(['city', 'slug'])
        places.unique('code', { partial: { code: { $exists: true } } })
        places.ttl('expires_at', { seconds: 0 })
        places.text({ name: 10, description: 1 })
        places.geo('location')
        places.hashed('tenant_id')
        places.wildcard('attributes')
      })
      schema.createCollection('logs', (logs) => logs.capped({ size: 1024 * 1024, max: 1000 }))
      schema.createCollection('names', (names) => names.collation({ locale: 'en', strength: 2 }))
    })
    await mongo.collection('users').insertOne({ name: 'An', legacy: 1 })

    await migrate((schema) => {
      schema.alterCollection('users', (users) => {
        users.renameField('name', 'full_name')
        users.setField('plan', 'free')
        users.unsetField('legacy')
        users.dropField('legacy')
        users.int('age').required()
        users.index('plan')
      })
      schema.alterCollection('users', (users) => {
        users.string('email')
      })
      schema.defer(async () => {
        await mongo.from('users').whereNull('email').update({ age: 1, email: '' })
      })
      schema.alterCollection('places', (places) => places.dropIndex('name_1'))
    })

    const user = await mongo.from('users').firstOrFail()
    assert.equal(user.full_name, 'An')
    assert.equal(user.plan, 'free')
    assert.equal(user.email, '')
  })

  test('time series', async ({ cleanup }) => {
    const { migrate } = migrator({ cleanup })
    await migrate((schema) => {
      schema.createCollection('events', (events) => {
        events.timeSeries({ timeField: 'at', metaField: 'source', expireAfterSeconds: 86400 })
      })
    })
  }).skip(async () => olderThan(5), 'Needs MongoDB 5')

  test('make migrations and run seeders', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    const ace = await app.app.container.make('ace')
    ace.addLoader(new ListLoader([MongoSeed, MakeMongoMigration]))
    await ace.boot()
    ace.ui.switchMode('raw')

    for (const name of ['users', 'add_age_to_users', 'alter_users']) {
      assert.equal((await ace.exec('make:mongo-migration', [name])).exitCode, 0)
    }
    const logs = ace.ui.logger
      .getLogs()
      .map(({ message }) => message)
      .join('\n')
    assert.match(logs, /\d+_create_users_collection\.ts/)
    assert.lengthOf(logs.match(/_alter_users_collection\.ts/g)!, 2)

    await app.seeder('main/a', `throw new Error('boom')`)
    await app.seeder('b_seeder', `await this.client.from('seeds').insert({})`)
    const result = await ace.exec('mongo:seed', [])
    assert.equal(result.exitCode, 1)
    assert.equal(await app.mongo.from('seeds').count(), 1)

    await ace.exec('mongo:seed', ['--files', 'database/mongo_seeders/b_seeder'])
    assert.equal(await app.mongo.from('seeds').count(), 2)
  })
})

test.group('Docs | factories', () => {
  test('make, create, stub and relationships', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })

    class Model extends BaseModel {
      static override $client(options: any = {}) {
        return options.client ?? mongo.connection(options.connection).queryClient
      }

      @column({ isPrimary: true })
      declare id: ObjectId
    }
    class Role extends Model {}
    class Post extends Model {
      @column.objectId()
      declare userId: ObjectId

      @column()
      declare tenantId: string
    }
    class User extends Model {
      @column()
      declare fullName: string

      @column()
      declare role: string

      @column()
      declare tenantId: string

      @hasMany(() => Post)
      declare posts: HasMany<typeof Post>

      @manyToMany(() => Role, { pivotColumns: ['level'] })
      declare roles: ManyToMany<typeof Role>
    }

    const PostFactory = Factory.define(Post, () => ({}))
      .state('published', () => {})
      .build()
    const RoleFactory = Factory.define(Role, () => ({})).build()
    const UserFactory = Factory.define(User, async ({ faker }) => ({
      fullName: faker.person.fullName(),
    }))
      .state('admin', (user) => {
        user.role = 'admin'
      })
      .relation('posts', () => PostFactory)
      .relation('roles', () => RoleFactory)
      .build()

    await UserFactory.make()
    await UserFactory.makeMany(3)
    await UserFactory.apply('admin').merge({ fullName: 'Virk' }).create()
    await UserFactory.merge([{ fullName: 'a' }, { fullName: 'b' }]).createMany(2)
    assert.equal(await User.query().count(), 3)

    const tapped = await UserFactory.merge({ fullName: 'x' })
      .apply('admin')
      .tap((user) => (user.role = 'tap'))
      .make()
    assert.equal(tapped.role, 'tap')

    const user = await UserFactory.with('posts', 2, (posts) => posts.apply('published'))
      .with('roles', 2, (roles) => roles.pivotAttributes([{ level: 1 }, { level: 2 }]))
      .create()
    assert.lengthOf(user.posts, 2)
    await UserFactory.with('posts').mergeRecursive({ tenantId: 'acme' }).create()
    assert.equal(await Post.query().where('tenantId', 'acme').count(), 1)

    const stub = await UserFactory.with('posts', 2).makeStubbed()
    assert.isDefined(stub.id)
    await UserFactory.makeStubbedMany(2)
  })
})
