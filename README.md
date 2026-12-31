# lucid-mongo

MongoDB ODM for AdonisJS 7, with an API similar to Lucid. It also works [without
AdonisJS](./docs/standalone.md).

```sh
npm install lucid-mongo
node ace configure lucid-mongo
```

> [!NOTE]
> Version 4 is a complete rewrite. Applications made with AdonisJS 4 must stay on version 3:
> `npm install lucid-mongo@3`.

```ts
import type { ObjectId } from 'mongodb'
import { BaseModel, column, embedsMany, hasMany } from 'lucid-mongo/orm'
import type { HasMany } from 'lucid-mongo/types/relations'

export default class User extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare email: string

  @embedsMany(() => Address)
  declare addresses: Address[]

  @hasMany(() => Post)
  declare posts: HasMany<typeof Post>
}

const users = await User.query()
  .where('addresses.city', 'Hanoi')
  .whereHas('posts', (query) => query.where('likes', '>', 10))
  .withCount('posts')
  .preload('posts')
  .paginate(1, 20)
```

## Features

- Query builder with the MongoDB conditions and update operators. Values are always data, so a
  request can not inject operators
- Models, hooks, scopes, serialization, and embedded documents. Saving sends the changes only
- Relationships: `hasOne`, `hasMany`, `belongsTo`, `hasManyThrough`, `manyToMany`, lists of ids, and
  polymorphic ones
- Aggregation pipelines, with helpers generated from the official MongoDB specifications
- Transactions, change streams, GridFS, full-text search and vector search
- Migrations, indexes, validators, seeders, factories, and ace commands
- Models generated from an existing database
- JSON:API documents
- Encrypted columns, with field level encryption or Queryable Encryption
- Stores for the session, cache, lock and limiter packages of AdonisJS
- Authentication providers, VineJS rules, health check and test helpers
- Shard keys, bulk writes, views, sessions and capped collections
- Can be used next to `@adonisjs/lucid`, with relationships between the models of both

## Requirements

- Node.js 24, and AdonisJS 7 unless you use it [standalone](./docs/standalone.md)
- `mongodb` driver 7.10 or later, or 8
- MongoDB server 4.4 or later. Transactions and change streams need a replica set

| AdonisJS | lucid-mongo | Branch    |
| -------- | ----------- | --------- |
| 7        | 4           | `develop` |
| 4        | 2, 3        | `3.x`     |
| 3        | 1           | `1.x`     |

## Documentation

Start with [getting started](./docs/getting-started.md), or see [all the pages](./docs/README.md).
Coming from version 3? Read the [upgrade guide](./docs/upgrade-from-v3.md) before you connect to an
existing database.

## License

[MIT](./LICENSE.md)
