# Relationships with Lucid

MongoDB models can reference the SQL models of `@adonisjs/lucid`, and the other way around. The
related models are fetched with a separate query, on their own database.

## From MongoDB to SQL

```ts
import type { ObjectId } from 'mongodb'
import { BaseModel, column } from 'lucid-mongo/orm'
import { sqlBelongsTo, sqlHasMany, type SqlBelongsTo, type SqlHasMany } from 'lucid-mongo/hybrid'
import Company from '#models/company'
import Invoice from '#models/invoice'

export default class Post extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare companyId: number | null

  @sqlBelongsTo(() => Company)
  declare company: SqlBelongsTo<typeof Company>

  @sqlHasMany(() => Invoice)
  declare invoices: SqlHasMany<typeof Invoice>
}
```

They work with `preload`, `load`, `serialize` and `related`. The callback receives a Lucid query:

```ts
const posts = await Post.query()
  .preload('company')
  .preload('invoices', (query) => query.where('total', '>', 100))

await post.related('invoices').create({ total: 5 })
await post.related('company').associate(company)
```

There is also `sqlHasOne`.

## From SQL to MongoDB

```ts
import { BaseModel, column } from '@adonisjs/lucid/orm'
import { loadMongo, mongoHasMany, relatedMongo } from 'lucid-mongo/hybrid'
import Post from '#models/post'

export default class Company extends BaseModel {
  @column({ isPrimary: true })
  declare id: number

  @mongoHasMany(() => Post)
  declare posts: Post[]
}
```

The query builder of Lucid does not know these relationships, so load them with a function. It accepts
one model or a list, and makes a single query:

```ts
const companies = await Company.query()
await loadMongo(companies, 'posts', (query) => query.orderBy('title'))
companies[0].posts

await relatedMongo(company, 'posts').create({ title: 'New' })
await relatedMongo(company, 'posts').query().where('title', 'New')
```

Loaded models are part of the serialized output. There are also `mongoHasOne` and `mongoBelongsTo`.

## Keys

- The defaults are the ones of the other relationships: `companyId`, `postId`... Use `localKey` and
  `foreignKey` to change them.
- Store the id of a MongoDB document in a string column of 24 characters. It is converted for you.

## Limitations

- `has`, `whereHas` and `withCount` are not available, since a query can not use both databases. Fetch
  the ids first, and use `whereIn`.
- A transaction only covers its own database.
