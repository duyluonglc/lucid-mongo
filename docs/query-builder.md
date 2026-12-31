# Query builder

```ts
import mongo from 'lucid-mongo/services/mongo'

const users = await mongo
  .from('users')
  .where('age', '>=', 18)
  .whereIn('role', ['admin', 'editor'])
  .orderBy('name')
  .limit(10)
```

`Model.query()` returns the same builder. It also translates attribute names to field names, converts
values to the type of the column, and returns models. `mongo.from()` does neither: give it field names
and BSON values, such as `ObjectId` and `Date`.

A builder runs when you `await` it, or call `exec()`.

## Conditions

```ts
query.where('name', 'virk')
query.where('age', '>', 18)
query.where({ name: 'virk', active: true })
query.where((group) => group.where('age', '<', 18).orWhere('age', '>', 65))
```

Operators: `=`, `!=`, `<>`, `>`, `>=`, `<`, `<=`, `in`, `not in`, `between`, `not between`, `like`,
`not like`, `ilike`, `not ilike`.

As in SQL, `and` binds tighter than `or`: `a.orWhere(b).where(c)` means `a or (b and c)`.

Every family has `and`, `or` and `not` variants:

| Method | Variants |
| --- | --- |
| `where` | `andWhere`, `orWhere`, `whereNot`, `andWhereNot`, `orWhereNot` |
| `whereIn` | `andWhereIn`, `orWhereIn`, `whereNotIn`, `andWhereNotIn`, `orWhereNotIn` |
| `whereNull` | `andWhereNull`, `orWhereNull`, `whereNotNull`, `andWhereNotNull`, `orWhereNotNull` |
| `whereBetween` | `andWhereBetween`, `orWhereBetween`, `whereNotBetween`, `andWhereNotBetween`, `orWhereNotBetween` |
| `whereLike` | `andWhereLike`, `orWhereLike` |
| `whereILike` | `andWhereILike`, `orWhereILike` |
| `whereColumn` | `andWhereColumn`, `orWhereColumn`, `whereNotColumn` |

```ts
query.whereBetween('age', [18, 30])
query.whereLike('email', '%@adonisjs.com') // "%" any text, "_" any character
query.whereILike('name', 'vi%') // ignores case, cannot use an index well
query.whereColumn('updated_at', '>', 'created_at')
query.if(search, (q) => q.whereILike('name', `%${search}%`))
query.unless(isAdmin, (q) => q.where('active', true))
query.clearWhere()
```

## Values are data

A value is never read as a MongoDB operator. A request body such as `{ "password": { "$ne": null } }`
matches only a document whose password is that object.

```ts
query.where('password', request.input('password')) // safe
```

An `undefined` value, an unknown operator, and a field name starting with `$` throw
`E_INVALID_MONGO_QUERY`. Field names are not checked further: do not let users choose them without
an allow list.

`whereRaw` and `whereExpr` pass operators through. **Never give them unvalidated user input.**

```ts
query.whereRaw({ tags: { $exists: true, $not: { $size: 0 } } })
query.andWhereRaw({ age: { $gt: 18 } }).orWhereRaw({ admin: true })
query.whereExpr({ $gt: ['$spent', { $multiply: ['$budget', 2] }] })
```

`whereRaw` uses the field names of the database, even on a model. Its values are not converted.
`whereFilter` takes a MongoDB filter too, but it uses the names of the model and converts the values:

```ts
User.query().whereFilter({ $or: [{ id: { $in: ['64b7f0000000000000000001'] } }, { age: { $gte: 18 } }] })
```

## Null and missing fields

These differ from SQL.

| Condition | Matches `null` | Matches a missing field |
| --- | --- | --- |
| `where('a', null)`, `whereNull('a')` | yes | yes |
| `whereNotNull('a')` | no | no |
| `where('a', '!=', 1)`, `whereNot('a', 1)` | yes | yes |
| `whereNotIn('a', [1])` | unless `null` is listed | unless `null` is listed |
| `whereNot('a', '>', 1)`, `whereNotBetween`, `not like` | yes | yes |
| `where('a', '>', 1)` | no | no |

Also unlike SQL:

- On an array field, `where('tags', 'news')` matches when any item is `'news'`.
- Comparisons only match values of the same type. `where('age', '>', '18')` finds no number. A model
  column without a type does not convert the string.

To require the field:

```ts
query.whereFieldExists('nickname')
query.whereFieldMissing('nickname')
query.whereNot('status', 'banned').whereNotNull('status')
```

## MongoDB conditions

```ts
query.whereType('age', ['int', 'double'])
query.whereMod('quantity', 4, 0)
query.whereRegex('sku', /^AB-\d+$/) // do not build it from user input
query.whereJsonSchema({ required: ['email'] })
query.whereText('coffee', { language: 'en' }) // needs a text index

query.whereArrayContains('tags', 'news')
query.whereAll('tags', ['news', 'sport'])
query.whereSize('tags', 2)
query.whereElemMatch('items', (item) => item.where('sku', 'A1').where('quantity', '>', 1))

query.whereBitsAllSet('flags', [0, 2])
query.whereBitsAnySet('flags', 5)
query.whereBitsAllClear('flags', 2)
query.whereBitsAnyClear('flags', [1])
```

### Geospatial

Points are `[longitude, latitude]`. `whereNear` needs a geospatial index and sorts by distance.
Distances are in meters.

```ts
query.whereNear('location', [105.85, 21.02], { max: 5000 })
query.whereNearSphere('location', [105.85, 21.02], { min: 100 })
query.whereGeoWithin('location', polygon)
query.whereGeoIntersects('area', polygon)
query.whereWithinBox('location', [0, 0], [10, 10])
query.whereWithinCenter('location', [0, 0], 10) // unit of the coordinates
query.whereWithinCenterSphere('location', [0, 0], 5 / 6378.1) // radians
query.whereWithinPolygon('location', [[0, 0], [3, 6], [6, 0]])
```

When a query counts or aggregates (`count`, `paginate`, `sum`, `has`, `withCount`), the condition is
run as a `$geoNear` stage, with distances on a sphere. This needs a `2dsphere` index.

Counting and aggregating do not work when `orWhere` is used next to it, when it is grouped with other
conditions in a `where` callback, or with a search. Use `whereGeoWithin` or `whereWithinCenterSphere`
there.

`selectDistance` adds the distance to the results, in meters:

```ts
const places = await mongo
  .from('places')
  .whereNear('location', [105.8, 21], { max: 5000 })
  .selectDistance('distance')
```

On a model, the distance is in `$extras.distance`.

## Select

```ts
query.select('name', 'email') // "_id" is included
query.select(['name', 'email']).exclude('_id')
query.exclude('password')
query.selectSlice('comments', 5) // or (field, skip, count)
query.selectElemMatch('items', (item) => item.where('sku', 'A1'))
query.whereText('coffee').selectMeta('score', 'textScore')
query.selectRaw({ total: 1 })
query.clearSelect()
```

MongoDB does not mix `select` and `exclude`, except for `_id`. `selectElemMatch` cannot be used with `has()`, `whereHas()`, `withCount()` or a search: it throws
`E_INVALID_MONGO_QUERY`.

## Order, limit and offset

```ts
query.orderBy('age', 'desc').orderBy('name')
query.orderBy([{ field: 'age', direction: 'desc' }, 'name'])
query.whereText('coffee').orderByMeta('score', 'textScore')
query.limit(10).offset(20) // "skip" is an alias of "offset"
query.forPage(3, 20)
query.clearOrder().clearLimit().clearOffset()
```

## Fetch

```ts
const all = await query
const one = await query.first() // or null
const must = await query.firstOrFail() // E_ROW_NOT_FOUND, status 404
const found = await query.exists()
const emails = await query.pluck<string>('email')
```

`pluck`, `distinct`, `min`, `max` and `sum` return values as they are stored, for example `Date` and
`Decimal128`, even on a model.

## Pagination

```ts
const page = await mongo.from('users').orderBy('name').paginate(2, 20)

page.total
page.lastPage
page.baseUrl('/users').queryString({ q: 'vi' })
page.toJSON() // { meta, data }
```

The result is an array with the metadata. `paginate` runs a count and a query.

### Cursor pagination

Faster on large collections, because it does not skip documents.

```ts
const first = await mongo.from('posts').orderBy('views', 'desc').cursorPaginate(20)
const next = await mongo
  .from('posts')
  .orderBy('views', 'desc')
  .cursorPaginate(20, first.meta.nextCursor)

next.data
next.meta // { perPage, hasMorePages, nextCursor }
```

`_id` is added to the order. Every sorted field must have a value in every document. Keep the same
order for all pages. An invalid cursor throws `E_INVALID_CURSOR` (400).

## Cursors and chunks

For large results, without loading everything in memory:

```ts
for await (const user of mongo.from('users').cursor()) {
  console.log(user.email)
}

for await (const users of mongo.from('users').chunks(500)) {
  console.log(users.length)
}
```

On a model query, preloads run for each chunk. These two methods do not run fetch hooks.

## Aggregates

```ts
import type { Decimal128 } from 'mongodb'

await query.count() // a number, honors limit and offset
await query.estimatedCount() // whole collection, ignores conditions
await query.sum('amount') // 0 when empty
await query.sum<Decimal128>('price') // a decimal field gives Decimal128
await query.avg('amount') // null when empty
await query.min<number>('amount')
await query.max<number>('amount')
await query.distinct<string>('country')
```

For grouping, use a [pipeline](aggregation.md).

## Writes

```ts
await mongo.from('users').insert({ name: 'virk' })
await mongo.from('users').insertMany([{ name: 'a' }, { name: 'b' }], { ordered: false })

await mongo.from('users').where('name', 'a').update({ active: true }) // all matches
await mongo.from('users').where('name', 'a').update('active', false)
await mongo.from('users').where('name', 'a').updateOne({ active: true }) // first match
await mongo.from('users').where('email', 'a@b.c').upsert({ name: 'a' })
await mongo.from('users').where('name', 'a').increment('visits', 2)
await mongo.from('users').where('name', 'a').decrement('credits')
await mongo.from('users').where('active', false).delete()
```

They return the results of the driver (`modifiedCount`, `deletedCount`, ...).

- `insert` and `insertMany` store the documents as given, also on a model. Use `Model.create` to get
  types converted and hooks called.
- `update`, `updateOne`, `upsert` and `increment` translate names and values on a model query.
- They do not run model hooks, set timestamps or check the version column.
- `update` and `delete` do not accept `orderBy`, `limit` or `offset`. Use `findOneAndUpdate` to pick
  one document.

### Update operators

Give a callback to use MongoDB update operators. They apply atomically.

```ts
await mongo
  .from('users')
  .where('name', 'virk')
  .update((user) =>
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
```

Arrays:

```ts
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
```

Also `push`, `addManyToSet`, `pop(field, 'first' | 'last')`, `pull(field, value)`, `pullMany` and
`raw({ $set: {} })`. MongoDB rejects two operators on the same field or on a field and its parent.

### Aggregation pipeline updates

```ts
await mongo.from('orders').updatePipeline([{ $set: { total: { $multiply: ['$price', '$qty'] } } }])
```

Field names are the ones of the database. Do not put user input in the stages.

## findOneAndUpdate, findOneAndReplace, findOneAndDelete

One atomic operation that returns the document, or `null`. `orderBy` and `select` apply.

```ts
const job = await mongo
  .from('jobs')
  .where('status', 'pending')
  .orderBy('created_at')
  .findOneAndUpdate({ status: 'running' }) // returns the updated document

await mongo.from('jobs').where('name', 'x').findOneAndUpdate(
  { attempts: 1 },
  { upsert: true, returnDocument: 'before' }
)
await mongo.from('jobs').where('name', 'x').findOneAndReplace({ name: 'x', done: true })
await mongo.from('jobs').where('done', true).findOneAndDelete()
```

On a model query they return a model, without running hooks.

## Bulk writes

```ts
await mongo.from('users').bulkWrite(
  [
    { insertOne: { document: { name: 'a' } } },
    { updateMany: { filter: { name: 'b' }, update: { $set: { active: true } } } },
  ],
  { ordered: false }
)
```

Operations are the ones of the driver: field names of the database, no conversion, no conditions of
the query. Options go in the second argument.

### Bulk with names and operators

`bulk` uses the conditions and the update operators of the query builder. Values are data, as in
`where`. It is available on models too, where the inserted documents get their default values and
timestamps. Hooks are not called.

```ts
await User.bulk(
  (bulk) =>
    bulk
      .insert({ fullName: 'An' })
      .updateOne({ email: 'a@example.com' }, (update) => update.increment('loginCount'))
      .updateOne({ email: 'b@example.com' }, { fullName: 'Binh' }, { upsert: true })
      .deleteMany((query) => query.where('loginCount', 0)),
  { ordered: false }
)
```

## Tail a capped collection

`tail` yields the documents of a [capped collection](migrations.md#collection-options), then waits for
the new ones. It ends when the signal is aborted, or when nothing matches yet.

```ts
const controller = new AbortController()

for await (const log of mongo.from('logs').where('level', 'error').tail(controller)) {
  console.log(log)
}
```

## Options

```ts
query
  .hint({ email: 1 })
  .collation({ locale: 'en', strength: 2 })
  .comment('report')
  .maxTimeMS(5000)
  .readPreference('secondaryPreferred')
  .readConcern('majority')
  .writeConcern({ w: 'majority' })
  .allowDiskUse()
  .batchSize(500)
  .debug()
  .options({ let: { min: 1 } })
```

## Reuse and inspect

```ts
const base = mongo.from('users').where('active', true)
const admins = base.clone().where('role', 'admin')

admins.toMQL() // { operation: 'find' | 'aggregate', filter or pipeline, options }
await admins.explain('executionStats')
```

Builders are mutable, so call `clone()` before branching.
