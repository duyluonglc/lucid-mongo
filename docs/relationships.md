# Relationships

Declare the key columns, then the relationship. Related classes are given by a function, so files can
import each other.

```ts
import type { ObjectId } from 'mongodb'
import { BaseModel, column, hasMany, belongsTo } from 'lucid-mongo/orm'
import type { HasMany, BelongsTo } from 'lucid-mongo/types/relations'

class Author extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @hasMany(() => Article)
  declare articles: HasMany<typeof Article>
}

class Article extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column.objectId()
  declare authorId: ObjectId

  @belongsTo(() => Author)
  declare author: BelongsTo<typeof Author>
}
```

Use `@column.objectId()` for foreign keys, so both sides have the same type. Nothing is enforced by
the database, and deleting a model does not delete related ones.

## Types of relationships

Option values are attribute names, except the pivot options which are field names. Every relationship
also accepts `serializeAs`, `meta` and `onQuery` (called for each query of the relationship).

| Decorator | Keys and defaults |
| --- | --- |
| `hasOne`, `hasMany` | `localKey`: primary key of this model. `foreignKey`: `userId` on the related model |
| `belongsTo` | `foreignKey`: `userId` on **this** model. `localKey`: primary key of the related model |
| `manyToMany` | `localKey`, `relatedKey`: primary keys. `pivotCollection`: `role_user`. `pivotForeignKey`: `user_id`. `pivotRelatedForeignKey`: `role_id`. `pivotColumns`, `pivotTimestamps` |
| `hasManyThrough` | `[Related, Through]`. `localKey`, `foreignKey` (on Through), `throughLocalKey` (on Through), `throughForeignKey` (on Related) |
| `referMany` | `localKey` (required): a list of ids on this model. `relatedKey`: primary key of the related model |
| `morphOne`, `morphMany` | `name` (required): the related model has `<name>Type` and `<name>Id`. `localKey` |
| `morphTo` | `name`: defaults to the property name |

```ts
import type { ObjectId } from 'mongodb'
import {
  hasOne,
  manyToMany,
  hasManyThrough,
  referMany,
  morphMany,
  morphTo,
} from 'lucid-mongo/orm'
import type {
  HasOne,
  ManyToMany,
  HasManyThrough,
  ReferMany,
  MorphMany,
  MorphTo,
} from 'lucid-mongo/types/relations'

class Country extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  // Posts of the users of the country
  @hasManyThrough(() => [Post, User])
  declare posts: HasManyThrough<typeof Post>
}

class User extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column.objectId()
  declare countryId: ObjectId

  @column.objectId({ default: () => [] })
  declare favoriteIds: ObjectId[]

  @hasOne(() => Profile)
  declare profile: HasOne<typeof Profile>

  @manyToMany(() => Role, { pivotColumns: ['level'], pivotTimestamps: true })
  declare roles: ManyToMany<typeof Role>

  @referMany(() => Post, { localKey: 'favoriteIds' })
  declare favorites: ReferMany<typeof Post>
}

class Profile extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column.objectId()
  declare userId: ObjectId
}

class Role extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId
}

class Post extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column.objectId()
  declare userId: ObjectId

  @morphMany(() => Comment, { name: 'commentable' })
  declare comments: MorphMany<typeof Comment>
}

class Comment extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare commentableType: string | null

  @column.objectId()
  declare commentableId: ObjectId | null

  @morphTo(() => [Post, User])
  declare commentable: MorphTo<typeof Post | typeof User>
}
```

### Polymorphic types

The stored type is the collection name (`posts`). Set `static morphType = 'Post'` to store another
value.

### Pivot values

`pivotColumns` and timestamps are read into `$extras` with a `pivot_` prefix, such as
`role.$extras.pivot_level`. `pivotTimestamps: true` uses `created_at` and `updated_at`.

## Preload

```ts
const users = await User.query()
  .preload('profile')
  .preload('posts', (posts) => posts.orderBy('id', 'desc'))
  .preload('posts.comments') // nested

const user = await User.firstOrFail()
await user.load('roles')
await user.loadOnce('roles')
```

Each relationship is a separate query (two for `manyToMany` and `hasManyThrough`), not one per model.

### Limit per owner

`limit` would apply to the whole query. Use `groupLimit` inside the callback:

```ts
await User.query().preload('posts', (posts) => posts.groupLimit(3).groupOrderBy('id', 'desc'))
```

On MongoDB 5 and later the database limits the groups with `$setWindowFields`. On 4.4, and for
`manyToMany` and `hasManyThrough`, all related documents are fetched and cut in memory.

### Through embedded documents

```ts
import type { ObjectId } from 'mongodb'
import { EmbeddedModel, embedsMany } from 'lucid-mongo/orm'
import type { BelongsTo } from 'lucid-mongo/types/relations'

class OrderItem extends EmbeddedModel {
  @column.objectId()
  declare postId: ObjectId

  @belongsTo(() => Post)
  declare post: BelongsTo<typeof Post>
}

class Order extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @embedsMany(() => OrderItem)
  declare items: OrderItem[]
}

const orders = await Order.query().preload('items.post')
orders[0].items[0].post
```

`has`, `whereHas` and `withCount` do not go through embedded documents.

## Filter by relationships

```ts
await User.query().has('posts')
await User.query().has('posts', '>=', 3)
await User.query().doesntHave('posts')
await User.query().whereHas('posts', (posts) => posts.whereNotNull('publishedAt'))
await User.query().whereHas('posts', (posts) => posts.whereNotNull('publishedAt'), '>', 2)
await User.query().whereDoesntHave('posts', (posts) => posts.whereNull('publishedAt'))
await User.query().has('posts.comments') // nested
```

Each has `and` and `or` variants (`orHas`, `andWhereHas`, `orWhereDoesntHave`, ...). They also work
before `update`, `delete` and `count`. `morphTo` cannot be used here: filter on its type and id
columns.

## Aggregates of relationships

```ts
const users = await User.query()
  .withCount('posts')
  .withCount('posts', (posts) => posts.whereNotNull('publishedAt'), 'published')
  .withSum('posts', 'views')
  .withAvg('posts', 'views')
  .withMin('posts', 'views')
  .withMax('posts', 'views', undefined, 'best')
  .orderBy('posts_count', 'desc')

users[0].$extras.posts_count // also published, posts_sum_views, posts_avg_views, best

await users[0].loadCount('posts')
```

## Change related models

```ts
const user = await User.firstOrFail()
const post = new Post()
const role = await Role.create({})
const country = await Country.create({})
const comment = new Comment()

// hasOne, hasMany, morphOne, morphMany
await user.related('profile').create({})
await user.related('posts').create({})
await user.related('posts').createMany([{}, {}]) // not for hasOne, morphOne
await user.related('posts').save(post)
await user.related('posts').saveMany([post])
await user.related('posts').firstOrCreate({ title: 'a' })
await user.related('posts').updateOrCreate({ title: 'a' }, { views: 1 })
await user.related('posts').query().where('views', '>', 1)

// belongsTo and morphTo
await user.related('country').associate(country)
await user.related('country').dissociate()
await comment.related('commentable').associate(post)

// manyToMany
await user.related('roles').attach([role.id])
await user.related('roles').attach({ [role.id.toString()]: { level: 1 } })
await user.related('roles').sync([role]) // pass false as 2nd argument to keep the other links
await user.related('roles').detach()
await user.related('roles').create({ name: 'guest' }, { level: 3 })
await user.related('roles').pivotQuery().where('level', 3)

// referMany
await user.related('favorites').attach(post)
await user.related('favorites').detach(post)
await user.related('favorites').sync([post])
await user.related('favorites').create({})
```

`related()` saves the owner first when it is new. `sync` of `manyToMany` is not atomic: use a
transaction. `hasManyThrough` offers `query()` only.

## Performance

- Index the foreign fields: `posts.user_id`, both fields of a pivot collection (unique pair), and
  `commentable_id` with `commentable_type`.
- `preload` is usually the cheapest way to load related data.
- `has`, `whereHas`, `withCount` and friends run a `$lookup` for each candidate document. Add
  conditions on the model itself, they run first and can use indexes.
- A `referMany` keeps the list of ids inside the document. Use it for short lists.

## MongoDB 4.4

`$lookup` stages with both keys and a pipeline do not exist before MongoDB 5. They are rewritten to
use `$expr` with `$in`, which on 4.4 does not use an index for `has`, `whereHas`, `withCount` and
`lookupRelation`. Preload is not affected. `groupLimit` cuts in memory.
