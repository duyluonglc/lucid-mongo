# Validation

With VineJS installed, the provider adds these rules.

```ts
import vine from '@vinejs/vine'

export const createPostValidator = vine.compile(
  vine.object({
    email: vine.string().email().mongoUnique({ collection: 'users' }),
    categoryId: vine.objectId().mongoExists({ collection: 'categories', column: 'id' }),
    authorId: vine.objectId().toObjectId(), // output is an ObjectId
  })
)
```

`mongoUnique` fails when a document has the value, `mongoExists` when none has it. They work on
strings and numbers.

| Option | Use |
| --- | --- |
| `collection` | required |
| `column` | field name of the database, default: the name of the input field |
| `connection` | connection name |
| `caseInsensitive` | compare with a collation. Add an index with the same collation |
| `filter(query, value, field)` | add conditions |

The column is not translated by a model, so write `full_name`, not `fullName`. A string is converted
to `ObjectId` only when the column is `id` or `_id`. For another ObjectId field, use a callback:

```ts
import { ObjectId } from 'mongodb'
import vine from '@vinejs/vine'

vine.objectId().mongoExists(async (mongo, value) => {
  return mongo.from('posts').where('user_id', new ObjectId(value)).exists()
})
```

The callback returns `true` when the value passes.

Ignore the current document on update:

```ts
import { ObjectId } from 'mongodb'
import vine from '@vinejs/vine'

const userId = new ObjectId()

vine.string().email().mongoUnique({
  collection: 'users',
  filter: (query) => {
    query.whereNot('_id', userId)
  },
})
```

A unique rule does not protect against two requests at the same time. Keep a unique index too.

`vine.objectId()` accepts a string of 24 hex characters. Call `toObjectId()` after the other rules.

Message keys: `mongo.unique`, `mongo.exists`, `mongo.objectId`.

Outside of an application, call `defineValidationRules(mongo)` from `lucid-mongo/vine` yourself.
