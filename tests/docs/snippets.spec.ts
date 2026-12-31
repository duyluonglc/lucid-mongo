/*
 * Runs the main examples of the documentation
 */
import { test } from '@japa/runner'
import { Readable } from 'node:stream'
import vine from '@vinejs/vine'
import { ObjectId, type UUID } from 'mongodb'
import type { DateTime } from 'luxon'
import type { TestContext } from '@japa/runner/core'
import { Hash } from '@adonisjs/core/hash'
import { compose, Secret } from '@adonisjs/core/helpers'
import { Scrypt } from '@adonisjs/core/hash/drivers/scrypt'

import { createApp } from '../integrations/app.ts'
import { createTestDatabase, MONGO_URL } from '../helpers.ts'
import { acc, expr } from '../../src/mql/main.ts'
import { MongoCheck } from '../../src/health/main.ts'
import { MongoDatabase } from '../../src/database/main.ts'
import { defineValidationRules } from '../../src/integrations/vine.ts'
import { mongoAssertions } from '../../src/integrations/japa.ts'
import { MongoTestUtils } from '../../src/integrations/test_utils.ts'
import { withAuthFinder, DbAccessTokensProvider } from '../../src/integrations/auth/main.ts'
import {
  BaseModel,
  beforeFetch,
  belongsTo,
  column,
  computed,
  createNamingStrategy,
  EmbeddedModel,
  embedsMany,
  embedsOne,
  hasMany,
  hasManyThrough,
  hasOne,
  manyToMany,
  morphMany,
  morphTo,
  referMany,
  scope,
  type ModelQueryBuilder,
} from '../../src/orm/main.ts'
import type {
  BelongsTo,
  HasMany,
  HasManyThrough,
  HasOne,
  ManyToMany,
  MorphMany,
  MorphTo,
  ReferMany,
} from '../../src/types/relations.ts'

let database: MongoDatabase

class Model extends BaseModel {
  static override $client(options: any = {}) {
    return options.client ?? database.connection(options.connection).queryClient
  }

  @column({ isPrimary: true })
  declare id: ObjectId
}

class Country extends Model {
  @hasManyThrough(() => [Post, User])
  declare posts: HasManyThrough<typeof Post>
}

class Profile extends Model {
  @column.objectId()
  declare userId: ObjectId
}

class Role extends Model {
  @column()
  declare name: string
}

class User extends Model {
  @column()
  declare fullName: string

  @column()
  declare email: string

  @column.objectId()
  declare countryId: ObjectId

  @column.objectId({ default: () => [] })
  declare favoriteIds: ObjectId[]

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @hasOne(() => Profile)
  declare profile: HasOne<typeof Profile>

  @hasMany(() => Post)
  declare posts: HasMany<typeof Post>

  @belongsTo(() => Country)
  declare country: BelongsTo<typeof Country>

  @manyToMany(() => Role, { pivotColumns: ['level'], pivotTimestamps: true })
  declare roles: ManyToMany<typeof Role>

  @referMany(() => Post, { localKey: 'favoriteIds' })
  declare favorites: ReferMany<typeof Post>

  @computed()
  get initial() {
    return this.fullName?.[0]
  }

  static adults = scope((query, name: string) => {
    query.where('fullName', name)
  })
}

class Post extends Model {
  @column.objectId()
  declare userId: ObjectId

  @column()
  declare title: string

  @column()
  declare views: number

  @column.dateTime()
  declare publishedAt: DateTime | null

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  @morphMany(() => Comment, { name: 'commentable' })
  declare comments: MorphMany<typeof Comment>
}

class Comment extends Model {
  @column()
  declare commentableType: string | null

  @column.objectId()
  declare commentableId: ObjectId | null

  @morphTo(() => [Post, User])
  declare commentable: MorphTo<typeof Post | typeof User>
}

class OrderItem extends EmbeddedModel {
  @column.objectId()
  declare postId: ObjectId

  @belongsTo(() => Post)
  declare post: BelongsTo<typeof Post>
}

class Order extends Model {
  @embedsMany(() => OrderItem)
  declare items: OrderItem[]
}

class Address extends EmbeddedModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare streetName: string
}

class Customer extends Model {
  @embedsOne(() => Address)
  declare address: Address | null

  @embedsMany(() => Address)
  declare otherAddresses: Address[]
}

class Product extends Model {
  @column.decimal()
  declare price: string

  @column.uuid()
  declare publicId: UUID

  @column.geoPoint()
  declare location: { longitude: number; latitude: number }

  @column({ default: () => [] })
  declare tags: string[]
}

class Account extends Model {
  @column()
  declare balance: number

  @column.version()
  declare version: number

  @beforeFetch()
  static hideDeleted(query: ModelQueryBuilder<any>) {
    query.whereNull('deleted_at')
  }
}

function setup(context: Pick<TestContext, 'cleanup'>) {
  const result = createTestDatabase(context)
  database = result.mongo
  return result
}

async function serverVersion() {
  const mongo = new MongoDatabase(
    { connection: 'primary', connections: { primary: { url: MONGO_URL } } },
    { async emit() {} }
  )
  const [major, minor] = await mongo.connection().serverVersion()
  await mongo.close()
  return major * 10 + minor
}

test.group('Docs | getting started', () => {
  test('connections, debug and health check', async ({ assert, cleanup }) => {
    const { mongo, queries } = setup({ cleanup })
    await mongo.from('users').insert({ email: 'foo@example.com' })
    assert.lengthOf(await mongo.from('users').where('email', 'foo@example.com'), 1)
    await mongo.collection('users').createIndex({ email: 1 }, { unique: true })

    assert.equal((await new MongoCheck(mongo.connection()).run()).status, 'ok')

    queries.length = 0
    await mongo.from('users').cursor().next()
    assert.lengthOf(queries, 1, 'cursors are reported')
  })
})

test.group('Docs | query builder', () => {
  test('conditions and fetching', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    const users = () => mongo.from('users')
    await users().insertMany([
      { name: 'a', age: 10, tags: ['news'] },
      { name: 'b', age: 30, nickname: null },
      { name: 'c', age: 70 },
    ])

    const count = (query: ReturnType<typeof users>) => query.count()
    assert.equal(
      await count(users().where((q) => q.where('age', '<', 18).orWhere('age', '>', 65))),
      2
    )
    assert.equal(await count(users().where('name', 'a').orWhere('age', 70).where('name', 'b')), 1)
    assert.equal(await count(users().whereNull('nickname')), 3)
    assert.equal(await count(users().whereNotNull('nickname')), 0)
    assert.equal(await count(users().where('age', '!=', 10)), 2)
    assert.equal(await count(users().whereNot('nickname', 'x')), 3)
    assert.equal(await count(users().where('age', '>', '18')), 0)
    assert.equal(await count(users().where('tags', 'news')), 1)
    assert.equal(await count(users().where('name', { $ne: null })), 0)
    assert.equal(await count(users().whereBetween('age', [18, 30])), 1)
    assert.equal(await count(users().whereLike('name', '%a%')), 1)
    assert.equal(await count(users().whereFieldMissing('nickname')), 2)
    assert.equal(await count(users().whereRaw({ tags: { $exists: true } })), 1)
    assert.equal(await count(users().whereType('age', ['int', 'double'])), 3)
    assert.equal(await count(users().whereAll('tags', ['news'])), 1)
    assert.throws(() => users().where('name', undefined))
    assert.throws(() => users().where('$where', 1))

    assert.deepEqual(await users().orderBy('age', 'desc').limit(2).pluck('name'), ['c', 'b'])
    assert.isNull(await users().where('name', 'z').first())
    assert.equal(await users().sum('age'), 110)
    assert.equal((await users().orderBy('name').paginate(2, 2)).toJSON().data.length, 1)

    const first = await users().orderBy('age', 'desc').cursorPaginate(2)
    const next = await users().orderBy('age', 'desc').cursorPaginate(2, first.meta.nextCursor)
    assert.deepEqual(
      next.data.map((row) => row.name),
      ['a']
    )
  })

  test('writes and update operators', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    const users = () => mongo.from('users').where('name', 'virk')
    await users().upsert({ nick: 'v' })
    await users().update((user) =>
      user
        .set('profile.city', 'Hanoi')
        .setOnInsert({ createdAt: new Date() })
        .unset('legacy', 'temp')
        .increment({ visits: 1, score: 5 })
        .multiply('price', 2)
        .min('lowest', 3)
        .max('highest', 10)
        .rename('nick', 'nickname')
        .currentDate('updatedAt')
        .bit('flags', 'or', 4)
    )
    assert.equal((await users().first())!.nickname, 'v')

    await mongo.from('posts').insert({ slug: 'hello', items: [{ priority: 2 }] })
    await mongo
      .from('posts')
      .where('slug', 'hello')
      .update((post) =>
        post
          .pushMany('tags', ['a', 'b'], { position: 0, slice: 10, sort: 1 })
          .addToSet('likers', 'virk')
          .pull('comments', (comment) => comment.where('spam', true))
          .set('items.$[item].done', true)
          .arrayFilters([{ 'item.priority': { $gt: 1 } }])
      )
    assert.isTrue((await mongo.from('posts').first())!.items[0].done)

    await mongo.from('orders').insert({ price: 2, qty: 3 })
    await mongo
      .from('orders')
      .updatePipeline([{ $set: { total: { $multiply: ['$price', '$qty'] } } }])
    assert.equal((await mongo.from('orders').first())!.total, 6)

    const jobs = () => mongo.from('jobs')
    await jobs().insert({ status: 'pending' })
    const job = await jobs().where('status', 'pending').findOneAndUpdate({ status: 'running' })
    assert.equal(job!.status, 'running')
    await jobs().where('name', 'x').findOneAndUpdate({ attempts: 1 }, { upsert: true })
    await jobs().where('name', 'x').findOneAndReplace({ name: 'x', done: true })
    assert.isNotNull(await jobs().where('done', true).findOneAndDelete())

    await jobs().bulkWrite([{ insertOne: { document: { name: 'a' } } }], { ordered: false })
    assert.equal((await jobs().explain()).ok, 1)
  })

  test('near, slices and decimal sums', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    await mongo.collection('places').createIndex({ location: '2dsphere' })
    await mongo.from('places').insert({
      tags: ['a', 'b'],
      location: { type: 'Point', coordinates: [1, 1] },
    })
    const near = () => mongo.from('places').whereNear('location', [1, 1])

    assert.equal(await near().count(), 1)
    assert.equal((await near().paginate(1)).total, 1)
    await assert.rejects(() => near().orWhere('name', 'x').count())
    assert.equal((await near().update({ name: 'x' })).modifiedCount, 1)

    await User.create({ favoriteIds: [new ObjectId(), new ObjectId()] })
    const [user] = await User.query().selectSlice('favoriteIds', 1).withCount('posts')
    assert.lengthOf(user.favoriteIds, 1)
    await assert.rejects(
      () =>
        User.query()
          .selectElemMatch('favoriteIds', (q) => q.where('a', 1))
          .withCount('posts')
          .exec(),
      /selectElemMatch/
    )

    await Product.create({ price: '1.50' })
    assert.equal(String(await Product.query().sum('price')), '1.50')
  })
})

test.group('Docs | models', () => {
  test('columns, naming, dirty and version', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })

    const product = await Product.create({
      price: '1.50',
      publicId: '7f1ecc65-1f0e-4c4b-9b4e-0e4a3f1e1c11' as any,
      location: { longitude: 1, latitude: 2 },
    })
    assert.equal((await Product.findOrFail(product.id.toString())).price, '1.50')
    assert.deepEqual(product.tags, [])

    class CountryCode extends Model {
      static override selfAssignPrimaryKey = true

      @column({ isPrimary: true })
      declare code: string
    }
    await CountryCode.create({ code: 'vn' })
    assert.isNotNull(await CountryCode.find('vn'))

    class Camel extends Model {
      static override namingStrategy = createNamingStrategy({
        collections: 'camelCase',
        columns: 'camelCase',
        serialized: 'snakeCase',
      })

      @column()
      declare fullName: string
    }
    Camel.boot()
    assert.equal(Camel.$getColumn('fullName')!.columnName, 'fullName')
    assert.equal(Camel.$getColumn('fullName')!.serializeAs, 'full_name')

    const account = await Account.create({ balance: 1 })
    const stale = await Account.findOrFail(account.id)
    account.balance = 2
    await account.save()
    stale.balance = 3
    await assert.rejects(() => stale.save(), /has been changed/)

    await mongo.from('accounts').update({ deleted_at: new Date() })
    assert.lengthOf(await Account.query(), 0)
    assert.lengthOf(await Account.query().paginate(1), 1, 'paginate skips the fetch hooks')
  })

  test('CRUD, scopes and serialization', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const user = await User.create({ fullName: 'Virk', email: 'virk@adonisjs.com' })
    await User.createMany([{ email: 'a@b.c' }, { email: 'd@e.f' }])
    await User.findByOrFail({ email: 'virk@adonisjs.com' })
    await User.firstOrCreate({ email: 'a@b.c' }, { fullName: 'A' })
    await User.updateOrCreate({ email: 'a@b.c' }, { fullName: 'B' })
    await User.updateOrCreateMany('email', [{ email: 'a@b.c', fullName: 'C' }])
    await user.merge({ email: 'x@y.z' }).save()
    await user.refresh()

    assert.lengthOf(await User.query().withScopes((scopes) => scopes.adults('C')), 1)
    assert.deepEqual(user.serialize({ fields: ['initial'] }), { initial: 'V' })
    assert.isString(user.serialize().id)
    assert.instanceOf((await User.query().pluck('createdAt'))[0], Date)
  })

  test('embedded documents', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const customer = await Customer.create({
      address: { streetName: 'Main' },
      otherAddresses: [],
    })
    customer.address!.streetName = 'Second'
    customer.otherAddresses.push({ streetName: 'Third' } as Address)
    await customer.save()

    assert.lengthOf(await Customer.query().where('address.streetName', 'Second'), 1)
    assert.lengthOf(
      await Customer.query().whereElemMatch('otherAddresses', (a) =>
        a.where('streetName', 'Third')
      ),
      1
    )
  })
})

test.group('Docs | relationships', () => {
  test('preload, filter, aggregate and change', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const country = await Country.create({})
    const user = await User.create({ fullName: 'A' })
    const post = new Post()
    const comment = new Comment()

    await user.related('profile').create({})
    await user.related('posts').create({ views: 2 })
    await user.related('posts').createMany([{}, {}])
    await user.related('posts').save(post)
    await user.related('posts').saveMany([post])
    await user.related('posts').firstOrCreate({ title: 'a' })
    await user.related('posts').updateOrCreate({ title: 'a' }, { views: 1 })
    assert.lengthOf(await user.related('posts').query().where('views', '>', 1), 1)

    await user.related('country').associate(country)
    await user.related('country').dissociate()
    await user.related('country').associate(country)
    await comment.related('commentable').associate(post)

    const role = await Role.create({ name: 'admin' })
    await user.related('roles').attach([role.id])
    await user.related('roles').attach({ [role.id.toString()]: { level: 1 } })
    await user.related('roles').sync([role])
    await user.related('roles').create({ name: 'guest' }, { level: 3 })
    assert.equal(await user.related('roles').pivotQuery().where('level', 3).count(), 1)
    await user.related('favorites').attach(post)
    await user.related('favorites').detach(post)
    await user.related('favorites').sync([post])
    await user.related('favorites').create({})

    const users = await User.query()
      .preload('profile')
      .preload('posts', (posts) => posts.orderBy('id', 'desc'))
      .preload('posts.comments')
      .preload('roles')
    assert.lengthOf(users[0].roles, 2)
    await users[0].loadOnce('roles')
    await User.query().preload('posts', (posts) => posts.groupLimit(3).groupOrderBy('id', 'desc'))
    assert.lengthOf((await Country.query().preload('posts'))[0].posts, 5)

    await User.query().has('posts', '>=', 3)
    await User.query().doesntHave('posts')
    await User.query().whereHas('posts', (posts) => posts.whereNotNull('publishedAt'), '>', 2)
    await User.query().whereDoesntHave('posts', (posts) => posts.whereNull('publishedAt'))
    assert.lengthOf(await User.query().has('posts.comments'), 1)

    const counted = await User.query()
      .withCount('posts')
      .withCount('posts', (posts) => posts.whereNotNull('publishedAt'), 'published')
      .withSum('posts', 'views')
      .withAvg('posts', 'views')
      .withMin('posts', 'views')
      .withMax('posts', 'views', undefined, 'best')
      .orderBy('posts_count', 'desc')
    assert.equal(counted[0].$extras.posts_count, 5)
    assert.equal(counted[0].$extras.best, 2)
    await counted[0].loadCount('posts')

    const orderPost = await Post.firstOrFail()
    await Order.create({ items: [{ postId: orderPost.id }] })
    const orders = await Order.query().preload('items.post')
    assert.isNotNull(orders[0].items[0].post)

    await user.related('roles').detach()
  })
})

test.group('Docs | aggregation', () => {
  test('pipelines', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    await mongo.from('orders').insert({ status: 'paid', customer_id: 1, amount: 4 })
    const rows = await mongo
      .pipeline('orders')
      .match({ status: 'paid' })
      .group({ _id: '$customer_id', total: acc.sum('$amount'), orders: acc.sum(1) })
      .sort({ total: -1 })
      .limit(10)
      .project({ customer: '$_id', total: 1, average: expr.divide('$total', '$orders') })
    assert.equal(rows[0].average, 4)

    await mongo
      .pipeline('users')
      .lookup({
        from: 'posts',
        localField: '_id',
        foreignField: 'user_id',
        pipeline: (posts) => posts.sort({ views: -1 }).limit(3),
        as: 'top_posts',
      })
      .facet({ total: (p) => p.count('value'), sample: (p) => p.sample(5) })
      .unionWith({ coll: 'archived_users', pipeline: (p) => p.limit(5) })

    await mongo.pipeline('users').set({ label: expr.literal('$name') })
    const pipeline = mongo.pipeline('users').match({ active: true })
    await pipeline.first()
    await pipeline.clone().options({ allowDiskUse: true, maxTimeMS: 5000 })
    await pipeline.explain()

    const user = await User.create({ fullName: 'A' })
    await user.related('posts').create({ views: 3, publishedAt: new Date() as any })
    const views = await Post.pipeline()
      .match((query) => query.where('publishedAt', '!=', null))
      .lookupRelation('user')
      .group({ _id: '$user.full_name', views: acc.sum('$views') })
    assert.deepEqual(views, [{ _id: 'A', views: 3 }])
  })

  test('database pipeline', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    assert.lengthOf(await mongo.pipeline(null).documents([{ a: 1 }]), 1)
  }).skip(async () => (await serverVersion()) < 51, 'Needs MongoDB 5.1')
})

test.group('Docs | transactions', () => {
  test('managed, manual and models', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    await User.create({ fullName: 'x' })
    await Post.create({})
    await mongo.from('stock').insert({ sku: 'A1', quantity: 1 })
    await mongo.from('orders').insert({})

    await mongo.transaction(async (trx) => {
      await trx.from('stock').where('sku', 'A1').decrement('quantity')
      await trx.collection('orders').insertOne({ sku: 'A1' }, { session: trx.session })
    })

    const trx = await mongo.transaction()
    await trx.from('users').insert({ name: 'virk' })
    await trx.rollback()

    await mongo.transaction(async (client) => {
      const user = await User.create({ fullName: 'Virk' }, { client })
      await user.related('posts').create({ title: 'Hello' })
      assert.lengthOf(await Post.query({ client }).where('userId', user.id), 1)
      const other = await User.findOrFail(user.id, { client })
      other.useTransaction(client)
      await other.delete()
    })
    await assert.rejects(() => mongo.transaction((client) => client.transaction()))
  })
})

test.group('Docs | change streams and GridFS', () => {
  test('watch a model', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await Post.create({})
    const stream = Post.watch({ where: (query) => query.where('title', 'en') })
    cleanup(() => stream.close())
    await stream.start()
    await Post.create({ title: 'en' })

    for await (const change of stream) {
      assert.equal(change.operation, 'insert')
      assert.equal(change.model!.title, 'en')
      break
    }
  })

  test('store files', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    const files = mongo.bucket('uploads')
    const id = await files.upload('photo.png', Readable.from([Buffer.from('abc')]), {
      metadata: { owner: 'virk' },
    })
    await files.upload('note.txt', 'text content')
    assert.isNotNull(await files.find(id))
    assert.lengthOf(await files.files().where('metadata.owner', 'virk'), 1)
    assert.equal((await files.read(id, { start: 0, end: 2 })).toString(), 'ab')
    await files.rename(id, 'new.png')
    await files.delete(id)
    await files.drop()
  })
})

const hash = new Hash(new Scrypt({ cost: 1024 }))

class Member extends compose(
  Model,
  withAuthFinder(() => hash, { uids: ['email'] })
) {
  static accessTokens = DbAccessTokensProvider.forModel(Member)

  @column()
  declare email: string

  @column({ serializeAs: null })
  declare password: string
}

test.group('Docs | auth and validation', () => {
  test('credentials and tokens', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await Member.create({ email: 'virk@adonisjs.com', password: 'secret' })
    const user = await Member.verifyCredentials('virk@adonisjs.com', 'secret')
    assert.isTrue(await user.verifyPassword('secret'))

    const token = await Member.accessTokens.create(user, ['posts:read'], {
      name: 'cli',
      expiresIn: '30 days',
    })
    assert.isNotNull(await Member.accessTokens.verify(new Secret(token.value!.release())))
    assert.lengthOf(await Member.accessTokens.all(user), 1)
    await Member.accessTokens.ensureIndexes()
    assert.equal(await Member.accessTokens.deleteAll(user), 1)
  })

  test('validation rules', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    defineValidationRules(mongo)
    const categoryId = new ObjectId()
    await mongo.from('categories').insert({ _id: categoryId })
    await mongo.from('posts').insert({ user_id: categoryId })

    const validator = vine.compile(
      vine.object({
        email: vine.string().email().mongoUnique({ collection: 'users' }),
        categoryId: vine.objectId().mongoExists({ collection: 'categories', column: 'id' }),
        authorId: vine.objectId().toObjectId(),
        ownerId: vine.objectId().mongoExists(async (db, value) => {
          return db.from('posts').where('user_id', new ObjectId(value)).exists()
        }),
      })
    )

    const id = categoryId.toString()
    const output = await validator.validate({
      email: 'a@b.com',
      categoryId: id,
      authorId: id,
      ownerId: id,
    })
    assert.instanceOf(output.authorId, ObjectId)
  })
})

test.group('Docs | testing', () => {
  test('assertions and wipe', async (context) => {
    const { app, mongo } = await createApp(context)
    database = mongo
    mongoAssertions(app)({} as any)
    const assertions = context.mongo

    const post = await Post.create({ title: 'Hello' })
    await assertions.assertHas('posts', { title: 'Hello' }, 1)
    await assertions.assertMissing('posts', { title: 'Bye' })
    await assertions.assertModelExists(post)
    await post.delete()
    await assertions.assertModelMissing(post)
    await assertions.assertEmpty('posts')
    await new MongoTestUtils(app).wipe()
  })
})

test.group('Docs | upgrade from version 3', () => {
  test('read old data', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })

    class Author extends Model {
      static override morphType = 'Author'
      static override collection = 'authors'

      @column({ columnName: 'fullName' })
      declare fullName: string

      @morphMany(() => Picture, { name: 'parent' })
      declare pictures: MorphMany<typeof Picture>
    }

    class Picture extends Model {
      static override collection = 'pictures'

      @column({ columnName: 'determiner' })
      declare parentType: string

      @column.objectId({ columnName: 'parent_id' })
      declare parentId: ObjectId

      @morphTo(() => [Author])
      declare parent: MorphTo<typeof Author>
    }

    const id = new ObjectId()
    await mongo.from('authors').insert({ _id: id, fullName: 'Virk' })
    await mongo.from('pictures').insert({ determiner: 'Author', parent_id: id })

    const [author] = await Author.query().preload('pictures')
    assert.lengthOf(author.pictures, 1)
    const [picture] = await Picture.query().preload('parent')
    assert.equal((picture.parent as unknown as Author).fullName, 'Virk')

    await mongo.from('posts').insert({ user_id: id.toString() })
    await mongo
      .from('posts')
      .whereType('user_id', 'string')
      .updatePipeline([{ $set: { user_id: { $toObjectId: '$user_id' } } }])
    assert.instanceOf((await mongo.from('posts').first())!.user_id, ObjectId)

    await assert.rejects(async () => mongo.from('users').where({ $or: [] }), /valid field name/)
  })
})
