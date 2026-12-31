# Schema and migrations

MongoDB creates collections on first write, so migrations are only needed for validators, indexes,
collection options and changes to existing documents. `node ace configure lucid-mongo` registers the
commands.

## Create a migration

```sh
node ace make:mongo-migration users
node ace make:mongo-migration add_age_to_users
node ace make:mongo-model User --migration --factory
```

Files go to `database/mongo_migrations`, named `<timestamp>_<action>_<collection>_collection.ts`.
Names such as `add_x_to_users` or `alter_users` give an `alterCollection` stub, others a
`createCollection` stub. `--create` and `--alter` force it.

```ts
import { BaseSchema } from 'lucid-mongo/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.createCollection('users', (users) => {
      users.string('email').required().unique()
      users.string('full_name').maxLength(100)
      users.int('age').min(0).nullable()
      users.date('created_at')
    })
  }

  async down() {
    this.schema.dropCollection('users')
  }
}
```

Calls on `this.schema` are queued and run in order after `up` or `down` returns. Field names are the
ones of the database.

| Method | Does |
| --- | --- |
| `createCollection(name, callback?)` | fails when it exists |
| `createCollectionIfNotExists(name, callback?)` | |
| `alterCollection(name, callback)` | |
| `dropCollection(name)` | fails when it does not exist |
| `dropCollectionIfExists(name)` | |
| `renameCollection(from, to)` | |
| `raw(command)` | a database command |
| `defer(async () => ...)` | a callback in the queue |
| `hasCollection(name)`, `hasIndex(collection, nameOrFields)` | read **now**, before the queued changes |

## Fields and validator

Declaring fields creates a `$jsonSchema` validator. A collection with no field has none.

| Method | BSON type |
| --- | --- |
| `string`, `boolean`, `date`, `objectId` | the same |
| `int`, `long`, `double`, `decimal` | the same |
| `number` | any number |
| `binary`, `uuid` | `binData`, the subtype is not checked |
| `enum(name, values)` | one of the values |
| `any(name)` | anything |
| `array(name, items?)`, `object(name, fields?)` | nested rules |

The driver stores a whole JavaScript number as `int`, so `double` rejects it. Use `number` to accept
both.

Modifiers: `required`, `nullable`, `min`, `max`, `minLength`, `maxLength` (items for arrays),
`pattern`, `description`, `index`, `unique`.

```ts
this.schema.createCollection('orders', (orders) => {
  orders.enum('status', ['new', 'paid']).required()
  orders.array('tags', (items) => items.string().maxLength(20)).max(10)
  orders.object('address', (address) => {
    address.string('city').required()
    address.additionalProperties(false)
  })
  orders.additionalProperties(false) // "_id" is still accepted
  orders.validation({ level: 'moderate', action: 'error' })
})
```

`jsonSchema(schema)` takes a raw schema, to which the fields are added.

## Indexes

```ts
this.schema.createCollection('places', (places) => {
  places.index('name')
  places.index({ city: 1, rating: -1 }, { name: 'city_rating' })
  places.unique(['city', 'slug'])
  places.unique('code', { partial: { code: { $exists: true } } })
  places.ttl('expires_at', { seconds: 0 })
  places.text({ name: 10, description: 1 }) // one text index per collection
  places.geo('location') // 2dsphere
  places.hashed('tenant_id')
  places.wildcard('attributes')
})
```

A missing field counts as `null` in a unique index. For an optional field, add `sparse` or `partial`.
Indexes declared on a field (`users.string('email').unique()`) work too, including on nested fields.

## Collection options

Some can only be set on creation: `capped`, `clustered`, `collation` and the time and meta fields of
`timeSeries`.

```ts
this.schema.createCollection('events', (events) => {
  events.timeSeries({ timeField: 'at', metaField: 'source', expireAfterSeconds: 86400 }) // 5.0
})
this.schema.createCollection('logs', (logs) => logs.capped({ size: 1024 * 1024, max: 1000 }))
this.schema.createCollection('names', (names) => names.collation({ locale: 'en', strength: 2 }))
```

Also `clustered()` (MongoDB 5.3), `changeStreamPreAndPostImages()` (6.0) and `options({})` for any
other option of the server.

## Views and sharding

```ts
this.schema.createView('active_users', 'users', (pipeline) =>
  pipeline.match((query) => query.where('active', true)).project({ name: 1 })
)
this.schema.dropView('active_users')

this.schema.shardCollection('orders', { tenant_id: 'hashed' })
```

- A view is read only. A model can use it with `static collection = 'active_users'`.
- `shardCollection` does nothing when the server is not a sharded cluster, so the same migration can
  run in development. Declare the [shard key](models.md#shard-key) on the model too.

## Encrypted fields

`encrypted` defines a field of [Queryable Encryption](encryption.md#queryable-encryption), when the
collection is created. It needs MongoDB 7.

```ts
this.schema.createCollection('cards', (collection) => {
  collection.encrypted('number', { bsonType: 'string', equality: true })
})
```

## Alter a collection

```ts
this.schema.alterCollection('users', (users) => {
  users.dropIndex('full_name_1') // name, or the fields it was created with
  users.renameField('name', 'full_name')
  users.setField('plan', 'free') // every document
  users.unsetField('legacy')
  users.dropField('legacy') // the rule of the validator
  users.int('age').required()
  users.index('plan')
})
```

The changes run in this order:

1. drop indexes and search indexes
2. hide and unhide indexes (`hideIndex`, `unhideIndex`)
3. data changes (`renameField`, `setField`, `unsetField`), skipping the current validator
4. collection options and the new validator
5. create indexes and search indexes

Fields are merged with the current validator: declaring a field replaces its rule, `required()` must
be repeated, and the other fields stay. `dropField` does not touch the documents.

## Other data changes

`this.db` is the query client. Calls made directly in `up` run **before** the queued changes, so use
`defer` to run them in order:

```ts
this.schema.alterCollection('users', (users) => users.string('email'))

this.defer(async (db) => {
  await db.from('users').whereNull('email').update({ email: '' })
})
```

`this.now()` gives the current date.

## Migrations are not atomic

MongoDB cannot create indexes or change collections in a transaction. When a migration fails, the
changes made so far stay and it is not recorded. Undo them by hand, or write migrations that can run
again (`createCollectionIfNotExists`, `dropCollectionIfExists`, `hasIndex`).

## Commands

| Command | Does | Flags |
| --- | --- | --- |
| `mongo:migrate` | runs pending migrations | `--disable-locks` |
| `mongo:rollback` | reverts the latest batch | `--batch`, `--step`, `--disable-locks` |
| `mongo:reset` | reverts everything | `--disable-locks` |
| `mongo:refresh` | reset, then migrate | `--step`, `--seed`, `--disable-locks` |
| `mongo:fresh` | wipe, then migrate | `--seed`, `--disable-locks` |
| `mongo:status` | lists migrations | |
| `mongo:wipe` | drops all collections and views | |
| `mongo:truncate` | deletes all documents, keeps history, indexes and validators | |
| `mongo:seed` | runs seeders | `--files` (`-f`), `--interactive` (`-i`) |
| `mongo:generate-models` | writes the [models of existing collections](models.md#generate-from-a-database) | `--sample`, `--force` |
| `make:mongo-migration`, `make:mongo-model`, `make:mongo-seeder`, `make:mongo-factory` | creates a file | |

All `mongo:*` commands accept `--connection` (`-c`). `--batch=0` rolls back everything.

In production, the commands that change the database ask for confirmation. `--force` skips it, and is
required where nobody can answer. `mongo:seed`, `mongo:status` and `mongo:generate-models` do not ask.

## Lock and history

One process migrates at a time. The lock is a document in `adonis_schema_lock`, renewed while the
migrations run. It expires 30 seconds after a process dies. A second process fails with
`E_UNABLE_ACQUIRE_LOCK`.

The history is in `adonis_schema`, one document per file with `name`, `batch` and `migration_time`.
`mongo:status` shows `corrupt` for an entry whose file is gone, and a rollback that needs it fails
without reverting anything.

## Config

```ts
// config/mongodb.ts
import env from '#start/env'
import { defineConfig } from 'lucid-mongo'

export default defineConfig({
  connection: 'primary',
  connections: {
    primary: {
      url: env.get('MONGODB_URL'),
      migrations: {
        paths: ['database/mongo_migrations'],
        collectionName: 'adonis_schema',
        naturalSort: true,
        disableRollbacksInProduction: true,
      },
      seeders: {
        paths: ['database/mongo_seeders'],
        naturalSort: true,
      },
    },
  },
})
```

Every connection reads the default folders. With more than one, give each its own `paths`.

## Search and vector indexes

Need MongoDB Atlas, or a deployment with MongoDB Search. The server builds them in the background.

```ts
this.schema.createCollection('posts', (posts) => {
  posts.searchIndex('default', { mappings: { dynamic: true } })
  posts.vectorSearchIndex('embedding', {
    dimensions: 1536,
    similarity: 'cosine',
    filters: ['language'],
    // name: 'embedding_vector', quantization: 'scalar'
  })
})

this.schema.alterCollection('posts', (posts) => posts.dropSearchIndex('default'))
```

Use `updateSearchIndex(name, definition)` within `alterCollection` to change a search index without
dropping it.

## Seeders

```sh
node ace make:mongo-seeder User
```

```ts
// database/mongo_seeders/user_seeder.ts
import { BaseSeeder } from 'lucid-mongo/seeders'

export default class extends BaseSeeder {
  static environment = ['development', 'test']

  async run() {
    await this.client.from('roles').where('name', 'admin').upsert({ label: 'Admin' })
    await User.firstOrCreate({ email: 'virk@adonisjs.com' }, {}, { client: this.client })
  }
}
```

- `this.client` is the connection of the command. Pass it to models with `client`, or they use their
  own connection.
- Seeders are not recorded: `mongo:seed` runs all of them every time. Make them safe to run again.
- `environment` limits a seeder to values of `NODE_ENV`.
- Files named `index` or `main` (or `_seeder` variants, or in such a folder) run first.
- A failed seeder does not stop the others. The command exits with code 1.
- `--files database/mongo_seeders/user_seeder` runs only that one.
