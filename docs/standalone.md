# Without AdonisJS

The query builder and the models can be used in any Node.js application, like a script, a worker, or
an application made with another framework.

```sh
npm install lucid-mongo@next mongodb luxon
npm install -D @types/luxon
```

## Connect

There is no provider to read a config file, so create the database yourself:

```ts
// mongo.ts
import { MongoDatabase } from 'lucid-mongo/database'
import { BaseModel } from 'lucid-mongo/orm'

export const mongo = new MongoDatabase({
  connection: 'main',
  connections: {
    main: { url: 'mongodb://127.0.0.1:27017', database: 'app' },
  },
})

BaseModel.useDatabase(mongo)
```

The options are the ones of [`config/mongodb.ts`](getting-started.md#config). Import this file before
you use a model:

```ts
import { mongo } from './mongo.js'
import User from './user.js'

const user = await User.create({ email: 'foo@example.com' })
await mongo.from('users').where('email', 'foo@example.com')

// Otherwise the process does not exit
await mongo.close()
```

## TypeScript

[Models](models.md) are the same as in AdonisJS. Their decorators need this option:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true
  }
}
```

Node.js can not run decorators by itself. Compile with `tsc`, or use a loader that supports them.

## Events

Set `debug: true` on the connection and `prettyPrintDebugQueries: true` to print the queries. To
handle the [events](getting-started.md#events) yourself, give an emitter. The queries are then no
longer printed for you:

```ts
import { EventEmitter } from 'node:events'
import { MongoDatabase, prettyPrint } from 'lucid-mongo/database'

const emitter = new EventEmitter()
emitter.on('mongo:query', prettyPrint)

const mongo = new MongoDatabase(config, emitter)
```

## Validation

The [rules for VineJS](validation.md) are registered with a function:

```ts
import { defineValidationRules } from 'lucid-mongo/vine'
import type {} from 'lucid-mongo/types/vine'

defineValidationRules(mongo)
```

## What needs AdonisJS

- `lucid-mongo` itself, `lucid-mongo/services/mongo` and `lucid-mongo/mongodb_provider`
- The `mongo:*` and `make:mongo-*` commands, so also migrations and seeders. Create the indexes with
  the driver: `mongo.collection('users').createIndex({ email: 1 }, { unique: true })`
- [Auth](auth.md), the [stores](stores.md), and the health check
