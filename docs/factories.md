# Model factories

Factories create fake models for tests and seeders. Install Faker:

```sh
npm install -D @faker-js/faker
node ace make:mongo-factory User
```

## Define

```ts
// database/mongo_factories/user_factory.ts
import factory from 'lucid-mongo/factories'
import User from '#models/user'
import { PostFactory } from '#database/mongo_factories/post_factory'

export const UserFactory = factory
  .define(User, async ({ faker }) => {
    return {
      fullName: faker.person.fullName(),
      email: faker.internet.email(),
    }
  })
  .state('admin', (user) => {
    user.role = 'admin'
  })
  .relation('posts', () => PostFactory)
  .build()
```

Call `build()` last. Keys are attribute names, and the result of `define` can be any part of the
attributes.

## Make and create

```ts
await UserFactory.make() // not saved
await UserFactory.makeMany(3)
await UserFactory.create() // saved, model hooks run
await UserFactory.createMany(3)

await UserFactory.apply('admin').merge({ fullName: 'Virk' }).create()
await UserFactory.merge([{ fullName: 'a' }, { fullName: 'b' }]).createMany(2)
```

Each call starts a new builder. Order of values: `define`, then `merge`, then states, then `tap`.

```ts
await UserFactory.tap((user, ctx) => {
  user.email = ctx.faker.internet.email({ provider: 'example.com' })
}).create()
```

`create` and `createMany` run in a transaction when the server is a replica set or sharded, so a
failure saves nothing. `ctx.$trx` holds it. Use `client(trx)` to join your own transaction, or
`connection('name')` for another connection.

## Stubs

`makeStubbed` makes models that look saved: they get an id (a new ObjectId) and their
relationships, but nothing is written.

```ts
import factory from 'lucid-mongo/factories'

const user = await UserFactory.with('posts', 2).makeStubbed()
await UserFactory.makeStubbedMany(2)

factory.stubId((counter) => String(counter).padStart(24, '0'))
```

## Relationships

Declare them with `relation`, then use `with(name, count, callback)`.

```ts
await UserFactory.with('posts', 3).create()
await UserFactory.with('posts', 2, (posts) => posts.apply('published')).create()

await UserFactory.with('posts', 1)
  .with('roles', 2, (roles) => roles.pivotAttributes([{ level: 1 }, { level: 2 }]))
  .create()

await UserFactory.with('posts').mergeRecursive({ tenantId: 'acme' }).create()
```

- Supported: `hasOne`, `hasMany`, `belongsTo`, `manyToMany`, `referMany`, `morphOne`, `morphMany`.
  `hasManyThrough` and `morphTo` throw.
- `belongsTo` models are created first, the others after the parent. Keys and polymorphic types are
  set for you.
- `count` is ignored for single relationships.
- `pivotAttributes` takes an object, or a list with one per model.
- `mergeRecursive` also applies to the related factories, so every model involved must accept the
  keys.

Embedded documents are plain attributes: return them from `define`.

## Hooks and customization

Set them before `build()`.

```ts
import factory from 'lucid-mongo/factories'
import Post from '#models/post'

export const PostFactory = factory
  .define(Post, ({ faker }) => ({ title: faker.lorem.sentence() }))
  .state('published', (post) => {
    post.publishedAt = DateTime.now()
  })
  .before('create', (builder, post, ctx) => {})
  .after('create', (builder, post, ctx) => {})
  .after('make', (builder, post) => {})
  .before('makeStubbed', (builder, post) => {})
  .after('makeStubbed', (builder, post) => {})
  .build()
```

`newUp((attributes, ctx, Model) => ...)` changes how the model is created, and
`merge((model, attributes) => ...)` how `merge` values are assigned.

States receive `(model, ctx, builder)`. `ctx` has `faker`, `isStubbed` and `$trx`.

## Faker locale

```ts
import { fakerVI } from '@faker-js/faker'
import factory from 'lucid-mongo/factories'

factory.useFaker(fakerVI)
```

## In seeders and tests

```ts
import { BaseSeeder } from 'lucid-mongo/seeders'

export default class extends BaseSeeder {
  async run() {
    await UserFactory.client(this.client).createMany(10)
  }
}
```

Reset the database between tests with [`testUtils.mongo().truncate()`](testing.md).
