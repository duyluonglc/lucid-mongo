# Getting started

## Requirements

- Node.js 24 or later
- AdonisJS 7. The models also work [without AdonisJS](standalone.md)
- The `mongodb` driver 7.10 or later, or 8
- MongoDB server 4.4 or later
- A replica set for [transactions](transactions.md) and change streams. A single node is enough

## Install

Version 4 is in beta, and uses the `next` tag:

```sh
npm install lucid-mongo@next
node ace configure lucid-mongo
```

`configure` does the following:

- creates `config/mongodb.ts`
- registers `lucid-mongo/mongodb_provider` and the [commands](migrations.md#commands) in `adonisrc.ts`
- adds `MONGODB_URL` to `.env` and `start/env.ts`
- offers to install the `mongodb` driver. Add `--install` to skip the question

Date columns use [luxon](https://moment.github.io/luxon/). Install it if your package manager did not.

## Config

```ts
// config/mongodb.ts
import env from '#start/env'
import { defineConfig } from 'lucid-mongo'

export default defineConfig({
  connection: 'mongodb',
  prettyPrintDebugQueries: true,
  connections: {
    mongodb: {
      url: env.get('MONGODB_URL'),
      // Takes precedence over the database name of the URL
      database: 'app',
      // Passed to the MongoClient of the driver
      options: { maxPoolSize: 20 },
      // Emit "mongo:query" for every query
      debug: false,
    },
  },
})
```

A database name is required, either in the URL or in `database`.

Connections open on the first operation, and close when the application terminates.

## Use it

```ts
import mongo from 'lucid-mongo/services/mongo'

await mongo.from('users').insert({ email: 'foo@example.com' })
const users = await mongo.from('users').where('email', 'foo@example.com')

// The collection of the official driver
await mongo.collection('users').createIndex({ email: 1 }, { unique: true })
```

Most applications use [models](models.md) instead. In the REPL, `await loadMongo()` and
`await loadMongoModels()` load the database and the models.

## Many connections

```ts
// config/mongodb.ts
import env from '#start/env'
import { defineConfig } from 'lucid-mongo'

export default defineConfig({
  connection: 'primary',
  connections: {
    primary: { url: env.get('MONGODB_URL') },
    analytics: { url: env.get('MONGODB_URL'), database: 'analytics' },
  },
})
```

```ts
import type { ObjectId } from 'mongodb'
import { BaseModel, column } from 'lucid-mongo/orm'

await mongo.connection('analytics').from('events').insert({ name: 'signup' })
await User.query({ connection: 'analytics' })

class Event extends BaseModel {
  static connection = 'analytics'

  @column({ isPrimary: true })
  declare id: ObjectId
}
```

## Debug queries

A query is reported when its connection has `debug: true`, or when you call `.debug()` on it.
Reported queries are printed to the console when `prettyPrintDebugQueries` is `true`.

```ts
await mongo.from('users').where('age', '>', 18).debug()
```

The events include the values of the queries. Do not enable them where logs must not contain user data.

## Events

```ts
// start/events.ts
import emitter from '@adonisjs/core/services/emitter'

emitter.on('mongo:query', (query) => {
  console.log(query.connection, query.collection, query.operation, query.duration)
})

emitter.on('mongo:connection:connect', (connection) => console.log(connection.name))
emitter.on('mongo:connection:disconnect', (connection) => console.log(connection.name))

// Emitted when "connection.connect()" fails
emitter.on('mongo:connection:error', ([error, connection]) => {
  console.log(connection.name, error.message)
})
```

`query` also has `database`, `command`, `model`, `inTransaction` and `error`.

## Health check

```ts
// start/health.ts
import { HealthChecks } from '@adonisjs/core/health'
import { MongoCheck } from 'lucid-mongo/health'
import mongo from 'lucid-mongo/services/mongo'

export const healthChecks = new HealthChecks().register([new MongoCheck(mongo.connection())])
```

## Use it next to Lucid

Both packages can be installed in one application. Names do not collide:

| | Lucid | lucid-mongo |
| --- | --- | --- |
| Config | `config/database.ts` | `config/mongodb.ts` |
| Service | `@adonisjs/lucid/services/db` | `lucid-mongo/services/mongo` |
| Container binding | `lucid.db` | `mongo.db` |
| Commands | `migration:*`, `db:*` | `mongo:*` |
| Test utils | `testUtils.db()` | `testUtils.mongo()` |
| Japa context | `db` | `mongo` |
| Validation rules | `unique`, `exists` | `mongoUnique`, `mongoExists` |
| REPL | `loadDb()`, `loadModels()` | `loadMongo()`, `loadMongoModels()` |

Each model extends the `BaseModel` of one package. See [relationships with
Lucid](hybrid.md) to connect the two.
