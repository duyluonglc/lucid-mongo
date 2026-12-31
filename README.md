# lucid-mongo

MongoDB ODM for AdonisJS, with an API similar to Lucid.

> [!WARNING]
> Version 4 is a complete rewrite and is under development. See the [roadmap](#roadmap) for what is
> available.

| AdonisJS | lucid-mongo | Branch    |
| -------- | ----------- | --------- |
| 7        | 4 (alpha)   | `develop` |
| 4        | 2, 3        | `3.x`     |
| 3        | 1           | `1.x`     |

## Requirements

- Node.js 24 or later
- AdonisJS 7
- `mongodb` driver 7.10 or later, or 8
- MongoDB server 4.4 or later. Transactions and change streams need a replica set

## Setup

Version 4 has not been published to npm yet. Once the package is installed, configure it with:

```sh
node ace configure lucid-mongo
```

The command creates `config/mongodb.ts`, registers the provider and defines the `MONGODB_URL`
environment variable. The package can be used next to `@adonisjs/lucid`, since they do not share
config files, container bindings or commands.

## Usage

```ts
import mongo from 'lucid-mongo/services/mongo'

// Collection of the official driver, from the default connection
const users = mongo.collection('users')
await users.insertOne({ email: 'foo@example.com' })

// Another connection
const events = mongo.connection('analytics').db.collection('events')
```

Connections are opened by the first operation, and closed when the application terminates.

## Roadmap

- [x] Connections, health check, `node ace configure`
- [x] Query builder
- [x] Models, hooks, serialization, pagination
- [x] Relationships, including embedded documents
- [x] Aggregation pipeline builder and all the MongoDB operators
- [ ] Transactions, migrations, seeders and factories
- [x] Auth, VineJS rules and test helpers
- [x] Search, vector search and GridFS
- [ ] Documentation and upgrade guide from version 3

## License

MIT
