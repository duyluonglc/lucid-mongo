import { test } from '@japa/runner'
import type { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import { acc } from '../../src/mql/main.ts'
import { createTestDatabase } from '../helpers.ts'
import type { MongoDatabase } from '../../src/database/main.ts'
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
import {
  BaseModel,
  belongsTo,
  column,
  EmbeddedModel,
  embedsMany,
  hasMany,
  hasManyThrough,
  hasOne,
  manyToMany,
  morphMany,
  morphTo,
  referMany,
} from '../../src/orm/main.ts'

/**
 * Every test has its own database
 */
let database: MongoDatabase

class Model extends BaseModel {
  static override $client(options: any = {}) {
    return options.client ?? database.connection().queryClient
  }

  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare name: string
}

class Country extends Model {
  @hasMany(() => User)
  declare users: HasMany<typeof User>

  @hasManyThrough(() => [Post, User])
  declare posts: HasManyThrough<typeof Post>
}

class User extends Model {
  @column.objectId()
  declare countryId: ObjectId | null

  @column.objectId({ default: () => [] })
  declare favoriteIds: ObjectId[]

  @belongsTo(() => Country)
  declare country: BelongsTo<typeof Country>

  @hasOne(() => Profile)
  declare profile: HasOne<typeof Profile>

  @hasMany(() => Post)
  declare posts: HasMany<typeof Post>

  @manyToMany(() => Role, { pivotColumns: ['level'], pivotTimestamps: true })
  declare roles: ManyToMany<typeof Role>

  @referMany(() => Post, { localKey: 'favoriteIds' })
  declare favorites: ReferMany<typeof Post>
}

class Profile extends Model {
  @column.objectId()
  declare userId: ObjectId
}

class Role extends Model {}

class Post extends Model {
  @column.objectId()
  declare userId: ObjectId

  @column()
  declare likes: number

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
  @column()
  declare quantity: number

  @column.objectId()
  declare postId: ObjectId

  @belongsTo(() => Post)
  declare post: BelongsTo<typeof Post>
}

class Order extends Model {
  @embedsMany(() => OrderItem)
  declare items: OrderItem[]
}

function setup({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const result = createTestDatabase({ cleanup })
  database = result.mongo
  return result
}

const names = (models: { name: string }[]) => models.map((model) => model.name)

/**
 * An has the posts a1 (1 like), a2 (5) and a3 (9). Binh has b1 (2). Chi has none
 */
async function seed() {
  const country = await Country.create({ name: 'Vietnam' })
  const an = await User.create({ name: 'An', countryId: country.id })
  const binh = await User.create({ name: 'Binh', countryId: country.id })
  const chi = await User.create({ name: 'Chi' })

  const posts = await an.related('posts').createMany([
    { name: 'a1', likes: 1 },
    { name: 'a2', likes: 5 },
    { name: 'a3', likes: 9 },
  ])
  const b1 = await binh.related('posts').create({ name: 'b1', likes: 2 })
  await posts[0].related('comments').createMany([{ name: 'c1' }, { name: 'c2' }])
  return { country, an, binh, chi, posts, b1 }
}

test.group('Relations | preload', () => {
  test('hasMany, belongsTo and hasOne', async ({ assert, cleanup }) => {
    const { queries } = setup({ cleanup })
    const { an } = await seed()
    await an.related('profile').create({ name: 'p' })
    queries.length = 0

    const users = await User.query()
      .orderBy('name')
      .preload('posts', (query) => query.orderBy('likes', 'desc').select('name'))
      .preload('profile')
      .preload('country')

    assert.lengthOf(queries, 4)
    assert.deepEqual(
      users.map((user) => names(user.posts)),
      [['a3', 'a2', 'a1'], ['b1'], []]
    )
    assert.equal(users[0].profile.name, 'p')
    assert.isNull(users[1].profile)
    assert.equal(users[1].country.name, 'Vietnam')
    assert.isNull(users[2].country)

    const json = users[0].serialize({
      fields: ['name'],
      relations: { posts: { fields: ['name'] }, country: { fields: ['name'] } },
    })
    assert.deepEqual(json.posts, [{ name: 'a3' }, { name: 'a2' }, { name: 'a1' }])
    assert.deepEqual(json.country, { name: 'Vietnam' })
  })

  test('nested relationships', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()
    const [country] = await Country.query()
      .preload('users', (query) => query.orderBy('name'))
      .preload('users.posts.comments')

    assert.deepEqual(names(country.users), ['An', 'Binh'])
    assert.lengthOf(country.users[0].posts[0].comments, 2)
  })

  test('limit the models of each owner', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()
    const users = await User.query()
      .orderBy('name')
      .preload('posts', (query) => query.groupLimit(2).groupOrderBy('likes', 'desc'))

    assert.deepEqual(
      users.map((user) => names(user.posts)),
      [['a3', 'a2'], ['b1'], []]
    )
  })

  test('hasManyThrough', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { country } = await seed()
    await country.load('posts', (query) => query.orderBy('name'))
    assert.deepEqual(names(country.posts), ['a1', 'a2', 'a3', 'b1'])
    assert.equal(await country.related('posts').query().where('likes', '>', 1).count(), 3)
  })

  test('through embedded documents', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { posts } = await seed()
    await Order.create({
      items: [
        { quantity: 1, postId: posts[1].id },
        { quantity: 2, postId: posts[0].id },
      ],
    })

    const [order] = await Order.query().preload('items.post')
    assert.deepEqual(
      order.items.map((item) => item.post.name),
      ['a2', 'a1']
    )
    assert.equal(order.serialize().items[0].post.name, 'a2')
  })

  test('within a transaction', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()
    await User.transaction(async (trx) => {
      const users = await User.query({ client: trx }).preload('posts').preload('country')
      assert.isTrue(users[0].posts[0].$trx === trx)
    })
  })

  test('reject unknown relationships', ({ assert, cleanup }) => {
    setup({ cleanup })
    assert.throws(
      () => User.query().preload('foo' as any),
      '"foo" is not defined as a relationship on "User" model'
    )
  })
})

test.group('Relations | old data', () => {
  class Author extends Model {
    @column.objectId()
    declare teamIds: ObjectId[]
  }

  class Team extends Model {
    @hasMany(() => Author, { foreignKey: 'teamIds' })
    declare authors: HasMany<typeof Author>
  }

  class Book extends Model {
    @column()
    declare authorId: string | null

    @column.objectId()
    declare editorId: ObjectId | null

    @belongsTo(() => Author)
    declare author: BelongsTo<typeof Author>

    @belongsTo(() => Author, { foreignKey: 'editorId' })
    declare editor: BelongsTo<typeof Author>
  }

  test('follow ids stored as strings', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    const [an, binh] = await Author.createMany([{ name: 'An' }, { name: 'Binh' }])
    await mongo.from('books').insertMany([
      { name: 'a', author_id: an.id.toString(), editor_id: binh.id.toString() },
      { name: 'b', author_id: 'unknown', editor_id: '' },
      { name: 'c', author_id: null, editor_id: binh.id },
    ])

    const books = await Book.query().orderBy('name').preload('author').preload('editor')
    assert.deepEqual(
      books.map((book) => [book.author?.name ?? null, book.editor?.name ?? null]),
      [
        ['An', 'Binh'],
        [null, null],
        [null, 'Binh'],
      ]
    )
    assert.isFalse(books[0].$isDirty)
    assert.equal((await books[0].related('author').query().firstOrFail()).name, 'An')
    assert.deepEqual(names(await Book.query().has('author')), ['a'])
    assert.deepEqual(names(await Book.query().doesntHave('author').orderBy('name')), ['b', 'c'])
    assert.notProperty((await Book.query().has('author'))[0].$extras, '__related_0_key')
  })

  test('group by a list of foreign keys', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const [first, second] = await Team.createMany([{ name: 'first' }, { name: 'second' }])
    await Author.createMany([
      { name: 'An', teamIds: [first.id, second.id] },
      { name: 'Binh', teamIds: [second.id] },
    ])

    const teams = await Team.query()
      .orderBy('name')
      .preload('authors', (query) => query.orderBy('name'))
    assert.deepEqual(
      teams.map((team) => names(team.authors)),
      [['An'], ['An', 'Binh']]
    )
    assert.deepEqual(names(await Team.query().has('authors', '=', 2)), ['second'])
  })
})

test.group('Relations | filter and count', () => {
  test('has and whereHas', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()
    const users = () => User.query().orderBy('name')

    assert.deepEqual(names(await users().has('posts')), ['An', 'Binh'])
    assert.deepEqual(names(await users().has('posts', '>', 1)), ['An'])
    assert.deepEqual(names(await users().has('posts', '=', 0)), ['Chi'])
    assert.deepEqual(names(await users().doesntHave('posts')), ['Chi'])
    assert.deepEqual(names(await users().whereHas('posts', (q) => q.where('likes', 2))), ['Binh'])
    assert.deepEqual(
      names(await users().whereHas('posts', (q) => q.where('likes', '>', 1), '=', 2)),
      ['An']
    )
    assert.deepEqual(names(await users().whereDoesntHave('posts', (q) => q.where('likes', 2))), [
      'An',
      'Chi',
    ])
    assert.deepEqual(names(await users().has('posts.comments')), ['An'])
    assert.deepEqual(names(await users().doesntHave('posts.comments')), ['Binh', 'Chi'])
    assert.deepEqual(names(await users().has('country')), ['An', 'Binh'])
    assert.deepEqual(names(await Country.query().whereHas('posts', (q) => q.where('likes', 2))), [
      'Vietnam',
    ])
  })

  test('combine with other conditions', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()
    const query = () => User.query().where('name', 'Chi').orHas('posts', '>', 1).orderBy('name')

    assert.deepEqual(names(await query()), ['An', 'Chi'])
    assert.equal(await query().count(), 2)
    assert.equal((await query().paginate(2, 1))[0].name, 'Chi')
    assert.deepEqual(
      names(
        await User.query()
          .where((group) => void group.has('posts').has('country'))
          .whereNot('name', 'An')
      ),
      ['Binh']
    )
    assert.notProperty((await query())[0].$extras, '__related_0')
  })

  test('update and delete', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()
    const { modifiedCount } = await User.query().has('posts').update({ name: 'X' })
    assert.equal(modifiedCount, 2)
    await User.query().doesntHave('posts').delete()
    assert.deepEqual(await User.query().pluck('name'), ['X', 'X'])
  })

  test('count and aggregate', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { an } = await seed()
    const users = await User.query()
      .withCount('posts')
      .withCount('posts', (query) => query.where('likes', '>', 1), 'popular')
      .withSum('posts', 'likes')
      .withMax('posts', 'likes', undefined, 'best')
      .orderBy('posts_count', 'desc')
      .orderBy('name')

    assert.deepEqual(
      users.map((user) => user.$extras),
      [
        { posts_count: 3, popular: 2, posts_sum_likes: 15, best: 9 },
        { posts_count: 1, popular: 1, posts_sum_likes: 2, best: 2 },
        { posts_count: 0, popular: 0, posts_sum_likes: 0, best: null },
      ]
    )

    await an.loadCount('posts')
    assert.equal(an.$extras.posts_count, 3)
  })

  test('select a part of an array along with a count', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { an, posts } = await seed()
    await an.related('favorites').attach(posts)

    const query = () => User.query().where('name', 'An').withCount('posts')
    const [user] = await query().selectSlice('favoriteIds', 1, 1)
    assert.isTrue(user.favoriteIds[0].equals(posts[1].id))
    assert.equal(user.name, 'An', 'other fields are kept')

    const [partial] = await query().select('name').selectSlice('favoriteIds', 2)
    assert.lengthOf(partial.favoriteIds, 2)
    assert.isUndefined(partial.countryId)
    assert.equal(partial.$extras.posts_count, 3)

    await assert.rejects(
      () => query().selectElemMatch('favoriteIds', (item) => item.whereRaw({ $ne: null })),
      /"selectElemMatch" can not be used along with a relationship/
    )
  })

  test('select fields along with a count', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()
    const [user] = await User.query().select('name').withCount('posts').orderBy('name')
    assert.equal(user.$extras.posts_count, 3)
    assert.isUndefined(user.countryId)
  })
})

test.group('Relations | pipeline', () => {
  test('join relationships', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()

    const rows = await Post.pipeline()
      .match((query) => query.where('likes', '>', 1))
      .lookupRelation('user')
      .group({ _id: '$user.name', likes: acc.sum('$likes') })
      .sort({ likes: -1 })
      .as<{ _id: string; likes: number }>()

    assert.deepEqual(rows, [
      { _id: 'An', likes: 14 },
      { _id: 'Binh', likes: 2 },
    ])
  })

  test('join within nested pipelines', async ({ assert, cleanup }) => {
    setup({ cleanup })
    await seed()

    const row = await User.pipeline()
      .facet({ users: (users) => users.lookupRelation('posts').sort({ name: 1 }) })
      .first()
    assert.deepEqual(
      row!.users.map((user: any) => user.posts.length),
      [3, 1, 0]
    )
  })
})

test.group('Relations | manage', () => {
  test('belongsTo', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { chi, country } = await seed()
    await chi.related('country').associate(country)
    assert.isTrue((await chi.refresh()).countryId!.equals(country.id))
    assert.equal((await chi.related('country').query().first())!.name, 'Vietnam')
    await chi.related('country').dissociate()
    assert.isNull((await chi.refresh()).countryId)
  })

  test('hasMany keeps its constraint with "or" conditions', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { binh } = await seed()
    const posts = await binh.related('posts').query().where('likes', 100).orWhere('likes', '>', 0)
    assert.deepEqual(names(posts), ['b1'])

    const post = await binh.related('posts').firstOrCreate({ name: 'b1' })
    assert.equal(post.likes, 2)
    await binh.related('posts').updateOrCreate({ name: 'a1' }, { likes: 7 })
    assert.equal(await binh.related('posts').query().count(), 2)
  })

  test('manyToMany', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })
    const { an, binh } = await seed()
    const [admin, editor] = await Role.createMany([{ name: 'admin' }, { name: 'editor' }])

    await an.related('roles').attach({ [admin.id.toString()]: { level: 1 } })
    await an.related('roles').attach([admin, editor.id])
    await binh.related('roles').attach(admin.id.toString())
    assert.equal(await mongo.from('role_user').count(), 3, 'links are not duplicated')

    const users = await User.query()
      .orderBy('name')
      .preload('roles', (query) => query.orderBy('name'))
    assert.deepEqual(
      users.map((user) => names(user.roles)),
      [['admin', 'editor'], ['admin'], []]
    )
    assert.equal(users[0].roles[0].$extras.pivot_level, 1)
    assert.isUndefined(users[1].roles[0].$extras.pivot_level)
    assert.instanceOf(users[0].roles[0].$extras.pivot_created_at, Date)

    assert.deepEqual(
      names(await User.query().whereHas('roles', (query) => query.where('name', 'editor'))),
      ['An']
    )
    assert.deepEqual(names(await an.related('roles').query().where('name', 'admin')), ['admin'])

    await an.related('roles').sync([editor])
    assert.deepEqual(names(await an.related('roles').query()), ['editor'])
    await an.related('roles').create({ name: 'guest' }, { level: 3 })
    assert.equal(await an.related('roles').pivotQuery().where('level', 3).count(), 1)
    await an.related('roles').detach()
    assert.isEmpty(await an.related('roles').query())
    assert.lengthOf(await binh.related('roles').query(), 1)
  })

  test('referMany', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { chi, posts } = await seed()
    chi.name = 'Changed'
    await chi.related('favorites').attach([posts[2], posts[0].id.toString()])
    await chi.related('favorites').attach(posts[0])
    assert.lengthOf(chi.favoriteIds, 2)
    assert.isTrue(chi.isDirty('name'), 'other changes are not lost')
    assert.isFalse(chi.isDirty('favoriteIds'))

    const user = await User.query().where('id', chi.id).preload('favorites').firstOrFail()
    assert.equal(user.name, 'Chi')
    assert.deepEqual(names(user.favorites), ['a3', 'a1'], 'keeps the order of the ids')
    assert.deepEqual(names(await User.query().has('favorites', '=', 2)), ['Chi'])

    await chi.load('favorites', (query) => query.orderBy('name'))
    assert.deepEqual(names(chi.favorites), ['a1', 'a3'])

    await chi.related('favorites').detach(posts[0])
    await chi.related('favorites').create({ name: 'new' })
    assert.deepEqual(names(await chi.related('favorites').query().orderBy('name')), ['a3', 'new'])
    await chi.related('favorites').sync([])
    assert.isEmpty((await User.findOrFail(chi.id)).favoriteIds)
  })

  test('polymorphic relationships', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const { an, posts } = await seed()
    const comment = await Comment.create({ name: 'c3' })
    await comment.related('commentable').associate(an)
    assert.equal(comment.commentableType, 'users')

    const comments = await Comment.query().orderBy('name').preload('commentable')
    assert.deepEqual(
      comments.map((item) => item.commentable.name),
      ['a1', 'a1', 'An']
    )
    assert.instanceOf(comments[2].commentable, User)
    assert.deepEqual(names(await Post.query().has('comments')), ['a1'])
    assert.lengthOf(await posts[0].related('comments').query(), 2)
    assert.throws(() => Comment.query().has('commentable'), /can not be used to filter or count/)
  })

  test('save the owner first', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const user = new User()
    user.name = 'New'
    const post = await user.related('posts').create({ name: 'x' })
    assert.isTrue(user.$isPersisted)
    assert.isTrue(post.userId.equals(user.id))
  })

  test('types', ({ expectTypeOf }) => {
    const user = new User()
    ;() => expectTypeOf(user.posts[0]).toMatchTypeOf<Post>()
    // @ts-expect-error
    ;() => user.related('name')
    // @ts-expect-error
    ;() => user.related('profile').createMany([])
    // @ts-expect-error
    ;() => User.create({ posts: [] })
  })
})
