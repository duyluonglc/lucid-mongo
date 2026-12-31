import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { Binary, Decimal128, Long, ObjectId, UUID } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import * as errors from '../../src/errors.ts'
import { createTestDatabase } from '../helpers.ts'
import type { ModelQueryBuilder } from '../../src/orm/model_query_builder.ts'
import {
  afterFetch,
  afterFind,
  afterPaginate,
  BaseModel,
  beforeCreate,
  beforeSave,
  beforeUpdate,
  column,
  computed,
  createNamingStrategy,
  EmbeddedModel,
  embedsMany,
  embedsOne,
  scope,
} from '../../src/orm/main.ts'

class City extends EmbeddedModel {
  @column()
  declare cityName: string
}

class Address extends EmbeddedModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare streetName: string

  @column({ default: 'home' })
  declare kind: string

  @embedsOne(() => City)
  declare city: City | null
}

function setup(context: Pick<TestContext, 'cleanup'>) {
  const { mongo, queries } = createTestDatabase(context)

  class User extends BaseModel {
    static events: string[] = []

    @column({ isPrimary: true })
    declare id: ObjectId

    @column()
    declare fullName: string

    @column({ serializeAs: null })
    declare password: string

    @column()
    declare age: number | null

    @column({ default: () => [] })
    declare tags: string[]

    @column()
    declare settings: Record<string, any>

    @column.objectId()
    declare teamId: ObjectId

    @embedsOne(() => Address)
    declare address: Address | null

    @embedsMany(() => Address)
    declare otherAddresses: Address[]

    @column.dateTime({ autoCreate: true })
    declare createdAt: DateTime

    @column.dateTime({ autoCreate: true, autoUpdate: true })
    declare updatedAt: DateTime

    @computed()
    get initials() {
      return this.fullName?.[0]
    }

    static adults = scope((query, age: number = 18) => {
      query.where('age', '>=', age)
    })

    @beforeCreate()
    static onCreate() {
      this.events.push('create')
    }

    @beforeUpdate()
    static onUpdate() {
      this.events.push('update')
    }

    @beforeSave()
    static async hash(user: User) {
      if (user.$dirty.password) {
        user.password = `hashed:${user.password}`
      }
    }

    @afterFind()
    static onFind() {
      this.events.push('find')
    }

    @afterFetch()
    static onFetch() {
      this.events.push('fetch')
    }

    @afterPaginate()
    static onPaginate() {
      this.events.push('paginate')
    }
  }

  User.useDatabase(mongo)
  return { User, mongo, queries }
}

test.group('Model | persistence', () => {
  test('create, find, update and delete', async ({ assert, cleanup }) => {
    const { User, mongo } = setup({ cleanup })
    assert.equal(User.collection, 'users')

    const user = await User.create({ fullName: 'An', age: 20, password: 'x' })
    assert.isTrue(user.$isPersisted)
    assert.isFalse(user.$isDirty)
    assert.instanceOf(user.id, ObjectId)
    assert.isTrue(DateTime.isDateTime(user.createdAt))
    assert.isTrue(user.createdAt.equals(user.updatedAt))

    const document = await mongo.from('users').first()
    assert.properties(document, ['_id', 'full_name', 'tags', 'created_at', 'updated_at'])
    assert.equal(document!.password, 'hashed:x')
    assert.instanceOf(document!.created_at, Date)

    const found = await User.findOrFail(user.id.toString())
    assert.instanceOf(found, User)
    assert.isFalse(found.$isLocal)
    assert.equal(found.fullName, 'An')
    assert.isTrue(found.createdAt.equals(user.createdAt))

    found.fullName = 'Binh'
    assert.deepEqual(found.$dirty, { fullName: 'Binh' })
    await found.save()
    assert.equal((await user.refresh()).fullName, 'Binh')

    await found.delete()
    assert.isNull(await User.find(user.id))
    assert.throws(() => (found.fullName = 'x'), 'Cannot mutate a deleted model instance')
    assert.deepEqual(User.events, ['create', 'find', 'update'])
  })

  test('return null for an invalid id', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    assert.isNull(await User.find('nope'))
    await assert.rejects(() => User.findOrFail('nope'), 'Row not found')
    await assert.rejects(() => User.find(undefined), /The value of "id" is undefined/)
  })

  test('update the paths that changed only', async ({ assert, cleanup }) => {
    const { User, queries } = setup({ cleanup })
    const { id } = await User.create({
      settings: { theme: { color: 'red', size: 1 }, lang: 'vi' },
      tags: ['a'],
    })

    const user = await User.findOrFail(id)
    user.settings.theme.color = 'blue'
    delete user.settings.lang
    user.tags.push('b')
    await user.save()

    const { $set, $unset } = queries.at(-1)!.command.update
    assert.deepEqual($set, {
      'settings.theme.color': 'blue',
      'tags': ['a', 'b'],
      'updated_at': $set.updated_at,
    })
    assert.deepEqual($unset, { 'settings.lang': '' })
    assert.deepEqual((await user.refresh()).settings, { theme: { color: 'blue', size: 1 } })
  })

  test('keep the changes made by others to the same object', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const { id } = await User.create({ settings: { a: 1, b: 1 } })
    const [first, second] = [await User.findOrFail(id), await User.findOrFail(id)]

    first.settings.a = 2
    second.settings.b = 2
    await first.save()
    await second.save()
    assert.deepEqual((await User.findOrFail(id)).settings, { a: 2, b: 2 })
  })

  test('remove undefined values, and store null', async ({ assert, cleanup }) => {
    const { User, mongo } = setup({ cleanup })
    const user = await User.create({ fullName: 'An', age: 1 })

    user.age = null
    user.fullName = undefined as any
    await user.save()

    const document = await mongo.from('users').first()
    assert.isNull(document!.age)
    assert.notProperty(document, 'full_name')
  })

  test('do nothing when there are no changes', async ({ assert, cleanup }) => {
    const { User, queries } = setup({ cleanup })
    const user = await User.create({ fullName: 'An' })
    const count = queries.length
    await user.save()
    user.fullName = 'An'
    await user.save()
    assert.lengthOf(queries, count)
  })

  test('create many models with a single insert', async ({ assert, cleanup }) => {
    const { User, queries } = setup({ cleanup })
    const users = await User.createMany([{ fullName: 'A' }, { fullName: 'B', password: 'x' }])

    assert.deepEqual(
      queries.map((query) => query.operation),
      ['insertMany']
    )
    assert.equal(users[1].password, 'hashed:x')
    assert.isTrue(users.every((user) => user.$isPersisted && user.id instanceof ObjectId))
    assert.lengthOf(await User.findMany(users.map((user) => user.id.toString())), 2)
  })

  test('reject unknown properties', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    await assert.rejects(() => User.create({ foo: 1 } as any), /Cannot assign "foo" to "User"/)
    await assert.rejects(
      () => User.create({ $isPersisted: true } as any),
      /Cannot assign "\$isPersisted"/
    )

    const user = await User.create({ foo: 1 } as any, { allowExtraProperties: true })
    assert.equal(user.$extras.foo, 1)
  })

  test('find or create', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const first = await User.firstOrCreate({ fullName: 'An' }, { age: 1 })
    const second = await User.firstOrCreate({ fullName: 'An' }, { age: 2 })
    assert.isTrue(first.id.equals(second.id))
    assert.equal(second.age, 1)

    const third = await User.updateOrCreate({ fullName: 'An' }, { age: 3 })
    assert.isTrue(third.id.equals(first.id))
    assert.equal((await first.refresh()).age, 3)

    const many = await User.updateOrCreateMany('fullName', [
      { fullName: 'An', age: 4 },
      { fullName: 'Binh', age: 5 },
    ])
    assert.deepEqual(
      many.map((user) => user.age),
      [4, 5]
    )
    assert.equal(await User.query().count(), 2)

    await User.fetchOrCreateMany('fullName', [{ fullName: 'An' }, { fullName: 'Chi' }])
    assert.equal(await User.query().count(), 3)
  })

  test('recover when a model is created in parallel', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    await User.$collection().createIndex({ full_name: 1 }, { unique: true })

    const users = await Promise.all(
      Array.from({ length: 5 }, () => User.firstOrCreate({ fullName: 'An' }))
    )
    assert.equal(new Set(users.map((user) => user.id.toString())).size, 1)
  })

  test('use a transaction', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const user = await User.create({ fullName: 'An' })

    await assert.rejects(() =>
      User.transaction(async (trx) => {
        await User.create({ fullName: 'Binh' }, { client: trx })
        user.useTransaction(trx)
        user.fullName = 'Chi'
        await user.save()
        assert.isTrue((await User.findOrFail(user.id, { client: trx })).$trx === trx)
        throw new Error('stop')
      })
    )

    assert.isUndefined(user.$trx)
    assert.deepEqual(await User.query().pluck('fullName'), ['An'])
  })

  test('detect stale models', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    class Item extends BaseModel {
      @column({ isPrimary: true })
      declare id: ObjectId

      @column()
      declare name: string

      @column.version()
      declare version: number
    }
    Item.useDatabase(mongo)

    const { id } = await Item.create({ name: 'a' })
    const [first, second] = [await Item.findOrFail(id), await Item.findOrFail(id)]
    first.name = 'b'
    await first.save()
    assert.equal(first.version, 2)

    second.name = 'c'
    await assert.rejects(() => second.save(), errors.E_STALE_MODEL as any)
    assert.equal((await Item.findOrFail(id)).name, 'b')
  })

  test('assign the primary key', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    class Country extends BaseModel {
      static override selfAssignPrimaryKey = true

      @column({ isPrimary: true })
      declare code: string

      @column()
      declare name: string
    }
    Country.useDatabase(mongo)

    await Country.create({ code: 'vn', name: 'Vietnam' })
    assert.equal((await Country.findOrFail('vn')).name, 'Vietnam')
    assert.deepEqual(await mongo.from('countries').first(), { _id: 'vn', name: 'Vietnam' })
  })
})

test.group('Model | embedded documents', () => {
  test('store and fetch', async ({ assert, cleanup }) => {
    const { User, mongo } = setup({ cleanup })
    const user = await User.create({
      address: { streetName: 'Hang Bai', city: { cityName: 'Hanoi' } } as any,
      otherAddresses: [{ streetName: 'A' }],
    })
    assert.instanceOf(user.address, Address)
    assert.instanceOf(user.address!.city, City)

    const document = (await mongo.from('users').first())!
    assert.deepEqual(document.address, {
      _id: user.address!.id,
      street_name: 'Hang Bai',
      kind: 'home',
      city: { city_name: 'Hanoi' },
    })

    const found = await User.findOrFail(user.id)
    assert.isFalse(found.$isDirty)
    assert.equal(found.address!.city!.cityName, 'Hanoi')
    assert.containSubset(found.serialize({ fields: ['address'] }), {
      address: { id: user.address!.id.toString(), streetName: 'Hang Bai' },
    })
  })

  test('update nested attributes', async ({ assert, cleanup }) => {
    const { User, queries } = setup({ cleanup })
    const { id } = await User.create({
      address: { streetName: 'A', city: { cityName: 'Hanoi' } } as any,
    })

    const user = await User.findOrFail(id)
    user.address!.city!.cityName = 'Hue'
    assert.deepEqual(Object.keys(user.$dirty), ['address'])
    await user.save()
    assert.sameMembers(Object.keys(queries.at(-1)!.command.update.$set), [
      'address.city.city_name',
      'updated_at',
    ])
    assert.isFalse(user.$isDirty)
  })

  test('add items to a list', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const user = await User.create({ otherAddresses: [{ streetName: 'A' }] })
    user.otherAddresses.push({ streetName: 'B' } as any)
    await user.save()

    assert.instanceOf(user.otherAddresses[1], Address)
    assert.instanceOf(user.otherAddresses[1].id, ObjectId)
    const found = await User.findOrFail(user.id)
    assert.isTrue(found.otherAddresses[1].id.equals(user.otherAddresses[1].id))

    await User.query()
      .where('id', user.id)
      .update((update) => update.push('otherAddresses', { streetName: 'C' }))
    await user.refresh()
    assert.deepEqual(
      user.otherAddresses.map(({ streetName, kind }) => [streetName, kind]),
      [
        ['A', 'home'],
        ['B', 'home'],
        ['C', 'home'],
      ]
    )
    assert.instanceOf(user.otherAddresses[2].id, ObjectId)
  })

  test('query by nested attributes', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const query = User.query()
      .where('address.city.cityName', 'Hanoi')
      .where('otherAddresses.0.streetName', 'A')
      .whereElemMatch('otherAddresses', (item) =>
        item.where('streetName', 'A').where('id', '64b7f0000000000000000001')
      )

    assert.deepEqual((query.toMQL() as any).filter, {
      'address.city.city_name': 'Hanoi',
      'other_addresses.0.street_name': 'A',
      'other_addresses': {
        $elemMatch: { street_name: 'A', _id: new ObjectId('64b7f0000000000000000001') },
      },
    })
  })
})

test.group('Model | queries', () => {
  test('convert names and values', ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const id = new ObjectId()
    const query = User.query()
      .where({ fullName: 'An', teamId: id.toString() })
      .whereIn('id', [id.toString()])
      .where('createdAt', '>', '2024-01-01T00:00:00.000Z')
      .orderBy('createdAt', 'desc')
      .select('fullName')

    assert.deepEqual(query.toMQL(), {
      collection: 'users',
      operation: 'find',
      filter: {
        full_name: 'An',
        team_id: id,
        _id: { $in: [id] },
        created_at: { $gt: new Date('2024-01-01T00:00:00.000Z') },
      },
      options: { projection: { full_name: 1 }, sort: { created_at: -1 } },
    })
  })

  test('convert a MongoDB filter', ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const id = new ObjectId()
    const query = User.query().whereFilter({
      $or: [{ id: { $in: [id.toString()] } }, { teamId: { $ne: id.toString() }, age: { $gte: 1 } }],
      createdAt: { $not: { $lt: '2024-01-01T00:00:00.000Z' } },
      fullName: /an/i,
      tags: { $exists: true, $all: ['a'] },
      otherAddresses: { $elemMatch: { id: id.toString(), streetName: 'x' } },
      $expr: { $eq: ['$a', '$b'] },
    })

    assert.deepEqual((query.toMQL() as any).filter, {
      $or: [{ _id: { $in: [id] } }, { team_id: { $ne: id }, age: { $gte: 1 } }],
      created_at: { $not: { $lt: new Date('2024-01-01T00:00:00.000Z') } },
      full_name: /an/i,
      tags: { $exists: true, $all: ['a'] },
      other_addresses: { $elemMatch: { _id: id, street_name: 'x' } },
      $expr: { $eq: ['$a', '$b'] },
    })
    assert.throws(() => User.query().whereFilter({ age: undefined }), /The value of "age"/)
  })

  test('scopes, hooks and pagination', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    await User.createManyQuietly([
      { fullName: 'A', age: 10 },
      { fullName: 'B', age: 20 },
      { fullName: 'C', age: 30 },
    ])

    const adults = await User.query()
      .withScopes((scopes) => scopes.adults())
      .orderBy('age')
    assert.deepEqual(
      adults.map((user) => user.fullName),
      ['B', 'C']
    )
    assert.throws(
      () => User.query().withScopes((scopes) => (scopes as any).truncate()),
      /"truncate" is not a query scope/
    )

    const page = await User.query().orderBy('age').paginate(1, 2)
    assert.deepInclude(page.serialize({ fields: ['fullName'] }), {
      data: [{ fullName: 'A' }, { fullName: 'B' }],
    })
    assert.equal(page.getMeta().total, 3)
    assert.deepEqual(User.events, ['fetch', 'paginate'])
  })

  test('types', ({ expectTypeOf, cleanup }) => {
    const { User } = setup({ cleanup })
    type Instance = InstanceType<typeof User>
    ;() => {
      const query: ModelQueryBuilder<typeof User> = User.query()
      expectTypeOf(query.first()).resolves.toEqualTypeOf<Instance | null>()
      expectTypeOf(User.find(1)).resolves.toEqualTypeOf<Instance | null>()
      expectTypeOf(User.create({ fullName: 'a' })).resolves.toEqualTypeOf<Instance>()
    }
    // @ts-expect-error
    ;() => User.create({ fullName: 1 })
    // @ts-expect-error
    ;() => User.create({ unknown: 1 })
    // @ts-expect-error
    ;() => User.query().withScopes((scopes) => scopes.adults('a'))
  })
})

test.group('Model | columns', () => {
  test('convert the types of MongoDB', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    class Product extends BaseModel {
      @column({ isPrimary: true })
      declare id: ObjectId

      @column.decimal()
      declare price: string

      @column.bigint()
      declare views: bigint

      @column.binary()
      declare content: Buffer

      @column.uuid()
      declare code: UUID

      @column.vector()
      declare embedding: number[]

      @column.date()
      declare releasedOn: DateTime

      @column.geoPoint()
      declare location: { longitude: number; latitude: number }
    }
    Product.useDatabase(mongo)

    const code = new UUID()
    const product = await Product.create({
      price: '10.10',
      views: 9007199254740993n,
      content: Buffer.from('abc'),
      code,
      embedding: [0.5, 0.25],
      releasedOn: DateTime.local(2024, 2, 3, 23, 30),
      location: { longitude: 105, latitude: 21 },
    })

    const document = (await mongo.collection('products').findOne({}, { promoteLongs: false }))!
    assert.instanceOf(document.price, Decimal128)
    assert.instanceOf(document.views, Long)
    assert.instanceOf(document.content, Binary)
    assert.deepEqual(document.released_on, new Date('2024-02-03T00:00:00.000Z'))
    assert.deepEqual(document.location, { type: 'Point', coordinates: [105, 21] })

    const found = await Product.findOrFail(product.id)
    assert.isFalse(found.$isDirty)
    assert.deepEqual(found.serialize(), {
      id: product.id.toString(),
      price: '10.10',
      views: '9007199254740993',
      content: 'YWJj',
      code: code.toString(),
      embedding: [0.5, 0.25],
      releasedOn: '2024-02-03',
      location: { longitude: 105, latitude: 21 },
    })
    assert.lengthOf(await Product.query().where('code', code.toString()), 1)
    assert.lengthOf(await Product.query().where('price', '>', '9'), 1)
  })

  test('accept the dates of other libraries', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const moment = { toDate: () => new Date(5) }
    const user = await User.create({ createdAt: moment as any })
    assert.equal(user.createdAt.toMillis(), 5)
    assert.equal(await User.query().where('createdAt', '<=', moment).count(), 1)
    assert.equal(
      await User.query()
        .whereFilter({ createdAt: { $gte: moment } })
        .count(),
      1
    )
  })

  test('reject invalid dates', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    await assert.rejects(
      () => User.create({ createdAt: 'nope' as any }),
      /Invalid value for "User.createdAt"/
    )
  })

  test('serialize', async ({ assert, cleanup }) => {
    const { User } = setup({ cleanup })
    const user = await User.create({ fullName: 'An', password: 'x', age: 1 })

    assert.notProperty(user.toJSON(), 'password')
    assert.equal(user.toJSON().initials, 'A')
    assert.deepEqual(user.serialize({ fields: { pick: ['id', 'fullName'] } }), {
      id: user.id.toString(),
      fullName: 'An',
    })
    assert.notProperty(user.serialize({ fields: { omit: ['age'] } }), 'age')
  })

  test('naming strategy and inheritance', ({ assert }) => {
    class Base extends BaseModel {
      static override namingStrategy = createNamingStrategy({
        columns: 'camelCase',
        pluralizeCollections: false,
      })

      @column({ isPrimary: true })
      declare id: ObjectId

      @column()
      declare createdBy: string
    }
    class BlogPost extends Base {
      @column()
      declare pageTitle: string
    }

    assert.equal(BlogPost.query === undefined, false)
    BlogPost.boot()
    assert.equal(BlogPost.collection, 'blog_post')
    assert.deepEqual([...BlogPost.$columns.keys()], ['id', 'createdBy', 'pageTitle'])
    assert.equal(BlogPost.$getColumn('pageTitle')!.columnName, 'pageTitle')
    assert.isFalse(Base.$hasColumn('pageTitle'))
  })
})
