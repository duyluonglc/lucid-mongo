# Search, change streams and GridFS

## Full-text search

`search` and `vectorSearch` need MongoDB Atlas, or a deployment with MongoDB Search. The search
indexes must exist, see [migrations](migrations.md#search-and-vector-indexes).

```ts
const posts = await Post.query()
  .search({ text: { path: 'title', query: 'coffee' } }, { index: 'default' })
  .where('userId', userId)
  .limit(10)

posts[0].$extras.score
```

Results are sorted by relevance. The operator is the MongoDB one, with database field names.
`scoreAs` renames the score, `false` removes it. A query has one search. Conditions filter the search
results. The [`search` helpers](aggregation.md#helpers) build operators.

## Vector search

```ts
const similar = await Post.query().vectorSearch('embedding', vector, {
  limit: 5,
  index: 'embedding_vector', // the default is "<field>_vector"
  numCandidates: 100, // the default is 20 x limit
  filter: (query) => query.where('language', 'en'), // applied during the search
})
```

`exact: true` compares all vectors. Fields used in `filter` must be declared as filters in the index.
Store vectors with `@column.vector()`.

## Change streams

Needs a replica set.

```ts
const stream = Post.watch({ where: (query) => query.where('language', 'en') })
await stream.start() // otherwise it starts on the first read

for await (const change of stream) {
  change.operation // 'insert', 'update', 'replace' or 'delete'
  change.id
  change.model // the model after the change, null when deleted
  change.updatedFields // database names
  change.removedFields
  change.resumeToken // store it to continue later
}
```

Options:

| Option | Use |
| --- | --- |
| `operations` | what to receive, the four above by default |
| `where` | conditions on the document. Deletes never match |
| `fullDocument` | default `updateLookup`: the current document |
| `fullDocumentBeforeChange` | fills `change.before`. MongoDB 6, with pre and post images on the collection |
| `resumeAfter`, `startAfter`, `startAtOperationTime` | where to start |
| `connection`, `client`, `batchSize`, `maxAwaitTimeMS` | |

Close it with `await stream.close()`, or declare it with `await using`. Leaving the loop closes it.
Run watchers in a long running process, such as an ace command, not in a request.

### The whole database

`mongo.watch(pipeline, options)` returns the change stream of the driver, for all the collections:

```ts
const stream = mongo.watch()
for await (const change of stream) {
  console.log(change)
}
```

## GridFS

Files stored in the database. Not transactional.

```ts
import { createReadStream } from 'node:fs'

const files = mongo.bucket('uploads') // default name "fs"

const id = await files.upload('photo.png', createReadStream('/tmp/photo.png'), {
  metadata: { owner: 'virk' },
})
await files.upload('note.txt', 'text content') // a string is content, not a path

await files.find(id)
await files.files().where('metadata.owner', 'virk')
const stream = files.download(id, { start: 0, end: 1024 })
const buffer = await files.read(id)
await files.rename(id, 'new.png')
await files.delete(id)
await files.drop() // every file of the bucket
```

In a controller:

```ts
import { createReadStream } from 'node:fs'
import type { HttpContext } from '@adonisjs/core/http'
import mongo from 'lucid-mongo/services/mongo'

export default class AvatarsController {
  async store({ request, response }: HttpContext) {
    const file = request.file('avatar')!
    const id = await mongo.bucket().upload(file.clientName, createReadStream(file.tmpPath!))

    return response.stream(mongo.bucket().download(id))
  }
}
```
