# Aggregation pipelines

```ts
import mongo from 'lucid-mongo/services/mongo'
import { acc, expr } from 'lucid-mongo/mql'

const rows = await mongo
  .pipeline('orders')
  .match({ status: 'paid' })
  .group({ _id: '$customer_id', total: acc.sum('$amount'), orders: acc.sum(1) })
  .sort({ total: -1 })
  .limit(10)
  .project({ customer: '$_id', total: 1, average: expr.divide('$total', '$orders') })
```

A pipeline has a method for each stage (`match`, `group`, `lookup`, `unwind`, `facet`, `bucket`,
`setWindowFields`, `merge`, `out`, ...). The JSDoc of each method gives the server version it needs.
It runs when awaited and returns documents as stored.

## Models

```ts
import { acc } from 'lucid-mongo/mql'

const rows = await Post.pipeline()
  .match((query) => query.where('publishedAt', '!=', null)) // attribute names
  .lookupRelation('user') // uses the relationship of the model
  .group({ _id: '$user.full_name', views: acc.sum('$views') }) // field names
  .as<{ _id: string; views: number }>()
```

`match` with a callback uses the query builder, so names and values are converted and values are safe.
All other stages use the names of the database. `lookupRelation(name, as?)` adds the related
documents, as an object for single relationships. It does not work with `morphTo`.

## Sub pipelines

```ts
await mongo
  .pipeline('users')
  .lookup({
    from: 'posts',
    localField: '_id',
    foreignField: 'user_id',
    pipeline: (posts) => posts.sort({ views: -1 }).limit(3),
    as: 'top_posts',
  })
  .facet({
    total: (p) => p.count('value'),
    sample: (p) => p.sample(5),
  })
  .unionWith({ coll: 'archived_users', pipeline: (p) => p.limit(5) })
```

## Helpers

```ts
import { acc, expr, search } from 'lucid-mongo/mql'

expr.add('$price', '$tax') // { $add: ['$price', '$tax'] }
expr.cond({ if: expr.gte('$age', 18), then: 'adult', else: 'child' })
acc.push('$title')
search.text({ path: 'title', query: 'coffee' })
```

`expr` builds expressions, `acc` accumulators and `search` operators of MongoDB Search. They only
build objects. Some need a newer server, such as `acc.count()` (5.0); the JSDoc says which.

## Untrusted values

In a pipeline, a string starting with `$` is a field path and an object with `$` keys is an operator.
Wrap user input with `expr.literal`, or use the callback of `match`.

```ts
import { expr } from 'lucid-mongo/mql'

const name = request.input('name')

await mongo.pipeline('users').match((query) => query.where('name', name))
await mongo.pipeline('users').set({ label: expr.literal(name) })
```

`match` with an object, `raw`, and every other stage pass values through. Never give them unvalidated
user input.

## Other methods

```ts
const pipeline = mongo.pipeline('users').match({ active: true })

await pipeline.first()
for await (const user of pipeline.cursor()) {
}
pipeline.clone().options({ allowDiskUse: true, maxTimeMS: 5000 }).debug()
pipeline.raw({ $addFields: { extra: 1 } }) // any stage
pipeline.toMQL()
await pipeline.explain()

// Without a collection, the pipeline runs on the database (MongoDB 5.1 and later)
await mongo.pipeline(null).documents([{ a: 1 }])
```

Use `trx.pipeline('users')` or `Post.pipeline({ client: trx })` inside a
[transaction](transactions.md).
