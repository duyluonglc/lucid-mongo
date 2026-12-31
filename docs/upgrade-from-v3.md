# Upgrade from version 3

Version 4 is a rewrite for AdonisJS 7: TypeScript, ES modules and driver 7 or 8. It is not a drop-in
replacement. Your data can stay, if the models describe it. Back up the database first.

## Start with the data

Do these before running anything against an existing database.

### Collection and field names

Version 3 stored attribute names exactly as you wrote them. Version 4 converts an attribute to snake
case, `fullName` becomes `full_name`.

| Your v3 data | Do |
| --- | --- |
| snake case (`user_id`, `created_at`) | keep the default, write attributes in camel case |
| camel case (`fullName`) | `createNamingStrategy({ columns: 'camelCase' })`, and set `columnName: 'created_at'` on timestamps |
| `nameConvention` was `'camel'` | `createNamingStrategy({ collections: 'camelCase', columns: 'camelCase' })` |
| mixed | `columnName` on each column |

Collections keep the same default, the plural snake case of the model name (`BlogPost` to
`blog_posts`). Names with digits or acronyms may differ: set `static collection`.

```ts
import { DateTime } from 'luxon'
import type { ObjectId } from 'mongodb'
import { BaseModel, column } from 'lucid-mongo/orm'

export default class User extends BaseModel {
  static collection = 'users'

  // Keeps "_id" in the JSON, as in v3
  @column({ isPrimary: true, serializeAs: '_id' })
  declare id: ObjectId

  @column({ columnName: 'fullName' })
  declare fullName: string

  @column.dateTime({ columnName: 'created_at', autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ columnName: 'updated_at', autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime
}
```

Timestamps are not added for you any more. Declare them as above.

JSON keys are camel case by default. Use `serialized: 'snakeCase'` to keep the old API responses
(this also changes pagination metadata keys).

### ObjectId

Version 3 converted only the fields in `objectIDs` (by default `_id`). Ids assigned from a relation
were stored as ObjectId, but ids copied from a request may be strings.

- ObjectId in the data: `@column.objectId()`.
- Strings in the data: use `@column()`, or convert the data first. A relationship between an ObjectId
  and a string matches nothing.

```ts
// Convert once
await mongo
  .from('posts')
  .whereType('user_id', 'string')
  .updatePipeline([{ $set: { user_id: { $toObjectId: '$user_id' } } }])
```

### Dates, geometry and booleans

| v3 | v4 |
| --- | --- |
| `static get dates` with moment | `@column.dateTime()` with luxon. Same BSON date |
| `static get geometries` | `@column.geoPoint()`, same GeoJSON and `{ latitude, longitude }` |
| `static get objectIDs` | `@column.objectId()` |
| `static get booleans` | no conversion, validate the input |
| pivot `created_at` stored as an ISO string | v4 writes dates: convert old values |

### Polymorphic types

Version 3 stored the **class name** (`User`) in the determiner field. Version 4 uses the collection
name (`users`). Set `morphType` on every model that owns a polymorphic relationship, and map your
field names:

```ts
import type { ObjectId } from 'mongodb'
import { morphMany, morphTo } from 'lucid-mongo/orm'
import type { MorphMany, MorphTo } from 'lucid-mongo/types/relations'

class Author extends BaseModel {
  static morphType = 'Author'

  @column({ isPrimary: true })
  declare id: ObjectId

  @morphMany(() => Picture, { name: 'parent' })
  declare pictures: MorphMany<typeof Picture>
}

class Picture extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  // v3 defaults. Use the field names your code passed to morphMany
  @column({ columnName: 'determiner' })
  declare parentType: string

  @column.objectId({ columnName: 'parent_id' })
  declare parentId: ObjectId

  @morphTo(() => [Author])
  declare parent: MorphTo<typeof Author>
}
```

### Pivot collections

The v3 name came from `camelCase(parent)` and `snake_case(related)`, sorted. For one word names
(`User`, `Role`) both versions give `role_user`. For longer names the result differs, and could
depend on the side that wrote it. Look at your database and set `pivotCollection`. Pivot field names
keep the same default (`user_id`).

### referMany and embedded documents

- `referMany` stored the plural foreign key, such as `item_ids`, or the name you passed (`items`):
  declare that attribute (with `columnName` if needed) and use `localKey`.
- `embedsOne` stored the snake case model name (`address`), `embedsMany` the plural (`emails`),
  or the name you passed (`billingAddress`): name the attribute or set `columnName`.
- Embedded documents have an `_id`: add `@column({ isPrimary: true }) declare id: ObjectId` to the
  embedded model.

### Migration history

Migrations have to be rewritten with the new schema API, see [migrations](migrations.md). The default
history collection is still `adonis_schema`, but old entries do not match the new file names: they show
as `corrupt` in `mongo:status`, and `mongo:reset` fails on them. Rename the old collection, or set
`migrations.collectionName` on the connection. The indexes created earlier stay, so write new
migrations only for new changes.

## Querying

Value objects are **not** operators any more. `where({ age: { $gte: 18 } })` looks for an age equal to
that object and silently finds nothing. A `$or` key throws.

| v3 | v4 |
| --- | --- |
| `await User.where(...).fetch()` | `await User.query().where(...)` |
| `User.all()` | `User.all()` |
| `User.where('name', 'x')` | `User.query().where('name', 'x')` |
| `where({ $or: [...] })`, `where({ age: { $gte: 18 } })` | `orWhere`, `where('age', '>=', 18)`, or `whereRaw` |
| `where('age').gt(18).lte(60)` | `where('age', '>', 18).where('age', '<=', 60)` |
| `whereNull(f)` (field missing) | `whereFieldMissing`, `whereNull` also matches `null` |
| `whereNotNull(f)` (field exists) | `whereNotNull` (not null) or `whereFieldExists` |
| `sort('-age')` | `orderBy('age', 'desc')` |
| `limit(10).skip(20)` | `limit(10).offset(20)` |
| `paginate(page, limit)` returning `{ data, total }` | `paginate(page, perPage)`, `toJSON()` is `{ meta, data }` |
| `near({ center, sphere }).maxDistance(n)` | `whereNear` or `whereNearSphere(field, point, { max: n })` |
| `count('position')`, `sum('salary', 'dept')` | a [pipeline](aggregation.md) with `group` |
| `max('age')`, `count()` | `query().max('age')`, `query().count()` |
| `pluck('name')` | `query().pluck('name')` |
| `ids()` | `query().pluck('id')` |
| `pair(a, b)` | build it from `pluck` or the rows |
| `Database.collection('users')` | `mongo.from('users')`, or `mongo.collection('users')` for the driver |
| `Database.connect()` | `mongo.connection().db` |
| `DEBUG=mquery` | `debug: true` with `prettyPrintDebugQueries` |

Date strings in conditions are converted for date columns of a model, not by `mongo.from()`.

## Models and relationships

| v3 | v4 |
| --- | --- |
| `static get collection()` | `static collection = '...'` |
| `static get primaryKey()` | `@column({ isPrimary: true })`, always stored as `_id` |
| `static get hidden / visible` | `serializeAs: null`, or `serialize({ fields })` |
| `static get computed` | `@computed()` getter |
| getters and setters | `consume`, `prepare`, `serialize` column options |
| `scopeActive(query)` | `static active = scope(...)`, `withScopes` |
| global scopes | `@beforeFetch`, `@beforeFind`, `@beforePaginate`. They do not cover `count` or writes |
| `addHook('beforeCreate')` | `@beforeCreate()` |
| `toJSON()`, `toObject()` | `serialize()` |
| `newUp`, `fill` | `new Model()`, `merge`, `fill` |
| `reload()` | `refresh()` |
| `isNew`, `dirty`, `$sideLoaded` | `$isNew`, `$dirty`, `$extras` |
| `findOrCreate` | `firstOrCreate` |
| `hasOne(M, localKey, foreignKey)` | `@hasOne(() => M, { localKey, foreignKey })` |
| `belongsTo(M, keyHere, keyThere)` | `@belongsTo(() => M, { foreignKey: keyHere, localKey: keyThere })` |
| `belongsToMany` | `@manyToMany` |
| `manyThrough(Through, 'method')` | `@hasManyThrough(() => [Related, Through])` |
| `morphMany(M, determiner, localKey)` | `@morphMany(() => M, { name })` |
| `referMany(M, ...)` | `@referMany(() => M, { localKey })` |
| `embedsOne`, `embedsMany` | `@embedsOne`, `@embedsMany` with `EmbeddedModel`, saved with the owner |
| `relation().create(...)` | `related('name').create(...)` |
| `with('posts')`, `with({ posts: {...} })` | `preload('posts', (query) => ...)` |
| `has`, `whereHas` were missing | available, see [Relationships](relationships.md) |

Relationship options are attribute names, not field names.

## Other features

| v3 | v4 |
| --- | --- |
| `config/database.js`, `LucidMongoProvider` | `config/mongodb.ts` with a URL, `lucid-mongo/mongodb_provider` |
| `host`, `port`, `username`, ... | one `url`, and `options` for the driver |
| `serializer: 'LucidMongo'` for auth | providers from [`lucid-mongo/auth`](auth.md) |
| token model | `auth_access_tokens`: issue new tokens, old ones are not read |
| `unique:users` validator | [`mongoUnique`](validation.md) |
| `Factory.blueprint` | [model factories](factories.md) |
| seeds, `this.create('users', ...)` migrations | [schema and migrations](migrations.md) |
| standalone use | not supported, AdonisJS 7 only |

Passwords hashed with bcrypt by AdonisJS 4 (`$2a$`, `$2b$`) can be verified by the `bcrypt` driver of
`@adonisjs/hash`.
