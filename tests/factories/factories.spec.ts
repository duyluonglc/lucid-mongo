import { test } from '@japa/runner'
import { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import { createTestDatabase } from '../helpers.ts'
import { Factory } from '../../src/factories/main.ts'
import type { MongoDatabase } from '../../src/database/main.ts'
import type {
  BelongsTo,
  HasMany,
  HasOne,
  ManyToMany,
  MorphMany,
  MorphOne,
  ReferMany,
} from '../../src/types/relations.ts'
import {
  BaseModel,
  belongsTo,
  column,
  hasMany,
  hasOne,
  manyToMany,
  morphMany,
  morphOne,
  referMany,
} from '../../src/orm/main.ts'

let database: MongoDatabase

class Model extends BaseModel {
  static override $client(options: any = {}) {
    return options.client ?? database.connection(options.connection).queryClient
  }

  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare name: string
}

class Team extends Model {}

class Profile extends Model {
  @column.objectId()
  declare userId: ObjectId
}

class Role extends Model {}

class Tag extends Model {}

class Image extends Model {
  @column()
  declare imageableType: string

  @column.objectId()
  declare imageableId: ObjectId
}

class Post extends Model {
  @column.objectId()
  declare userId: ObjectId

  @column()
  declare published: boolean
}

class User extends Model {
  @column()
  declare age: number

  @column.objectId()
  declare teamId: ObjectId

  @column.objectId()
  declare tagIds: ObjectId[]

  @belongsTo(() => Team)
  declare team: BelongsTo<typeof Team>

  @hasOne(() => Profile)
  declare profile: HasOne<typeof Profile>

  @hasMany(() => Post)
  declare posts: HasMany<typeof Post>

  @manyToMany(() => Role, { pivotColumns: ['level'] })
  declare roles: ManyToMany<typeof Role>

  @referMany(() => Tag, { localKey: 'tagIds' })
  declare tags: ReferMany<typeof Tag>

  @morphOne(() => Image, { name: 'imageable' })
  declare avatar: MorphOne<typeof Image>

  @morphMany(() => Image, { name: 'imageable' })
  declare images: MorphMany<typeof Image>
}

const named = ({ faker }: { faker: any }) => ({ name: faker.person.firstName() })

const TeamFactory = Factory.define(Team, named).build()
const ProfileFactory = Factory.define(Profile, named).build()
const RoleFactory = Factory.define(Role, named).build()
const TagFactory = Factory.define(Tag, named).build()
const ImageFactory = Factory.define(Image, named).build()
const PostFactory = Factory.define(Post, ({ faker }) => ({
  name: faker.lorem.word(),
  published: false,
}))
  .state('published', (post) => {
    post.published = true
  })
  .build()

const UserFactory = Factory.define(User, ({ faker }) => ({
  name: faker.person.firstName(),
  age: 20,
}))
  .state('adult', (user) => {
    user.age = 30
  })
  .relation('team', () => TeamFactory)
  .relation('profile', () => ProfileFactory)
  .relation('posts', () => PostFactory)
  .relation('roles', () => RoleFactory)
  .relation('tags', () => TagFactory)
  .relation('avatar', () => ImageFactory)
  .relation('images', () => ImageFactory)
  .build()

function setup({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const result = createTestDatabase({ cleanup })
  database = result.mongo
  return result
}

test.group('Factories', () => {
  test('make models without saving them', async ({ assert, cleanup }) => {
    setup({ cleanup })

    const user = await UserFactory.apply('adult').merge({ name: 'An' }).make()
    assert.instanceOf(user, User)
    assert.include(user.serialize(), { name: 'An', age: 30 })
    assert.isFalse(user.$isPersisted)

    const users = await UserFactory.merge([{ name: 'a' }, { name: 'b' }]).makeMany(2)
    assert.deepEqual(
      users.map(({ name }) => name),
      ['a', 'b']
    )
    assert.equal(await User.query().count(), 0)
  })

  test('create models', async ({ assert, cleanup }) => {
    setup({ cleanup })

    const user = await UserFactory.create()
    assert.isTrue(user.$isPersisted)
    assert.isUndefined(user.$trx)
    assert.isString(user.name)

    await UserFactory.createMany(3)
    assert.equal(await User.query().count(), 4)
  })

  test('create the relationships', async ({ assert, cleanup }) => {
    setup({ cleanup })

    const user = await UserFactory.with('team')
      .with('profile')
      .with('posts', 2)
      .with('posts', 1, (posts) => posts.apply('published'))
      .with('roles', 2, (roles) => roles.pivotAttributes([{ level: 1 }, { level: 2 }]))
      .with('tags', 2)
      .with('avatar')
      .with('images', 2)
      .create()

    const found = await User.query()
      .preload('team')
      .preload('profile')
      .preload('posts')
      .preload('roles')
      .preload('tags')
      .preload('images')
      .firstOrFail()

    assert.equal(String(found.team.id), String(user.teamId))
    assert.equal(String(found.profile.userId), String(user.id))
    assert.lengthOf(found.posts, 3)
    assert.lengthOf(
      found.posts.filter((post) => post.published),
      1
    )
    assert.sameMembers(
      found.roles.map((role) => role.$extras.pivot_level),
      [1, 2]
    )
    assert.lengthOf(found.tags, 2)
    assert.lengthOf(found.tagIds, 2)
    assert.lengthOf(found.images, 3)
    assert.isTrue(found.images.every((image) => image.imageableType === 'users'))

    assert.lengthOf(user.posts, 3)
    assert.lengthOf(user.tags, 2)
    assert.lengthOf(user.roles, 2)
    assert.instanceOf(user.profile, Profile)
  })

  test('stub models and their relationships', async ({ assert, cleanup }) => {
    setup({ cleanup })

    const user = await UserFactory.with('team')
      .with('profile')
      .with('posts', 2)
      .with('roles', 2)
      .with('tags', 2)
      .with('images')
      .makeStubbed()

    assert.instanceOf(user.id, ObjectId)
    assert.equal(String(user.teamId), String(user.team.id))
    assert.equal(String(user.profile.userId), String(user.id))
    assert.isTrue(user.posts.every((post) => String(post.userId) === String(user.id)))
    assert.lengthOf(user.roles, 2)
    assert.deepEqual(
      user.tagIds.map(String),
      user.tags.map((tag) => String(tag.id))
    )
    assert.equal(user.images[0].imageableType, 'users')
    assert.lengthOf(await UserFactory.makeStubbedMany(2), 2)
    assert.equal(await User.query().count(), 0)
  })

  test('nothing is saved when a part fails', async ({ assert, cleanup }) => {
    setup({ cleanup })

    await assert.rejects(
      () =>
        UserFactory.with('team')
          .with('posts', 1, (posts) =>
            posts.tap(() => {
              throw new Error('boom')
            })
          )
          .create(),
      'boom'
    )
    assert.equal(await User.query().count(), 0)
    assert.equal(await Team.query().count(), 0)
  })

  test('use the given client or connection', async ({ assert, cleanup }) => {
    const { mongo } = setup({ cleanup })

    const trx = await mongo.connection().queryClient.transaction()
    const user = await UserFactory.with('posts').client(trx).create()
    assert.strictEqual(user.$trx, trx)
    assert.equal(await User.query().count(), 0)
    await trx.rollback()
    assert.equal(await Post.query().count(), 0)

    await UserFactory.connection('primary').create()
    assert.equal(await User.query().count(), 1)
  })

  test('merge recursively', async ({ assert, cleanup }) => {
    setup({ cleanup })

    const user = await UserFactory.with('posts').mergeRecursive({ name: 'same' }).create()
    assert.equal(user.name, 'same')
    assert.equal(user.posts[0].name, 'same')
  })

  test('run the hooks and custom callbacks', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const events: string[] = []

    const factory = Factory.define(Team, () => ({ name: 'x' }))
      .before('create', () => void events.push('before:create'))
      .after('create', (_, __, ctx) => void events.push(`after:create:${!!ctx.$trx}`))
      .before('makeStubbed', () => void events.push('before:makeStubbed'))
      .after('makeStubbed', () => void events.push('after:makeStubbed'))
      .after('make', () => void events.push('after:make'))
      .newUp((attributes) => {
        const team = new Team()
        team.merge(attributes)
        events.push('newUp')
        return team
      })
      .merge((team, attributes) => {
        team.name = `${attributes.name ?? team.name}!`
      })
      .build()

    assert.equal((await factory.merge({ name: 'y' }).create()).name, 'y!')
    await factory.makeStubbed()

    assert.deepEqual(events, [
      'newUp',
      'after:make',
      'before:create',
      'after:create:true',
      'newUp',
      'after:make',
      'before:makeStubbed',
      'after:makeStubbed',
    ])
  })

  test('reject unknown states and relationships', async ({ assert, cleanup }) => {
    setup({ cleanup })

    await assert.rejects(() => UserFactory.apply('unknown' as any).make(), /undefined state/)
    assert.throws(() => UserFactory.with('unknown' as any), /Cannot reference "unknown"/)
  })

  test('change the ids of the stubbed models', async ({ assert, cleanup }) => {
    setup({ cleanup })
    const id = new ObjectId()
    Factory.stubId(() => id)
    cleanup(() => Factory.stubId(() => new ObjectId()))

    const team = await TeamFactory.makeStubbed()
    assert.equal(String(team.id), String(id))
  })
})
