# Encryption

Columns can be encrypted by the application, before they are sent. The database, its administrators and
its backups never see the values.

## Setup

```sh
npm install mongodb-client-encryption
node ace mongo:generate-encryption-key
```

Install the version of `mongodb-client-encryption` that matches your `mongodb` driver: 7 with 7, 8 with 8.
Store the generated key in `.env`, declare it in `start/env.ts`, and add it to the connection:

```ts
import env from '#start/env'
import { defineConfig } from 'lucid-mongo'

export default defineConfig({
  connection: 'mongodb',
  connections: {
    mongodb: {
      url: env.get('MONGODB_URL'),
      encryption: { localKey: env.get('MONGODB_ENCRYPTION_KEY') },
    },
  },
})
```

**Losing this key means losing the encrypted values.** Keep a copy in a safe place, away from the backups
of the database. In production, prefer a key management service with `kmsProviders`, `provider` and
`masterKey`, which take the [options of the driver](https://www.mongodb.com/docs/manual/core/queryable-encryption/fundamentals/kms-providers/).

## Encrypted columns

```ts
import type { ObjectId } from 'mongodb'
import { BaseModel, column } from 'lucid-mongo/orm'

export default class Patient extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  // Can not be used in conditions
  @column.encrypted()
  declare notes: string

  // Can be compared with a value
  @column.encrypted({ equality: true, serializeAs: null })
  declare ssn: string
}
```

Values are encrypted when they are saved, updated or compared, and decrypted when they are fetched:

```ts
const patient = await Patient.create({ ssn: '012-345-678', notes: 'Allergic to nuts' })
await Patient.query().where('ssn', '012-345-678').first()
```

- An attribute can be a string, a number, a date or an object. With `equality`, use strings, integers or
  dates.
- Encrypted columns are serialized like the others. Use `serializeAs: null` to hide them.
- `null` is not encrypted.
- Embedded models can have encrypted columns too.

With `equality`, the same value always gives the same result. Someone who reads the database can not
decrypt it, but can see which documents share a value. Avoid it for columns with few distinct values,
like a blood type, or use Queryable Encryption.

### What does not work

- Only `where` with a value, `whereIn`, `whereNot`, `whereNotIn` and `whereNull` can be used. Ranges and
  patterns throw an error.
- Sorting is meaningless, and a unique index only works with `equality`.
- `mongo.from('patients')` and `whereRaw` do not know the columns, so they **do not encrypt**. Values are
  still decrypted when they are fetched.
- Existing values are not encrypted by adding the decorator. Fetch and save them again, after changing
  the attribute.

If the connection has no `encryption`, saving an encrypted column throws an error. The value is never
stored as it is.

## Queryable Encryption

It needs MongoDB 7 and a replica set. Equal values look different in the database, even when they can be
queried. The collection must be [created with its encrypted fields](migrations.md#encrypted-fields), and
the options must match:

```ts
import type { ObjectId } from 'mongodb'
import { BaseModel, column } from 'lucid-mongo/orm'

export default class Card extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column.encrypted({ queryable: true, equality: true })
  declare number: string
}
```

The server has some limits for these collections: `query.update()` is rejected, because it updates many
documents, and so is a `bulk` with many updates. `findOneAndUpdate` needs `returnDocument: 'before'`.
Saving models, `updateOne` and `delete` work.

## Data keys

Every column has its own data key, created the first time it is used and stored in the `__keyVault`
collection, encrypted by the master key. `mongo:wipe`, `mongo:fresh` and `mongo:truncate` keep it.

The name of a key comes from the names of the collection and the field, or from the class for an embedded
model. Set `keyName` before you rename one of them, or the conditions on the old values stop matching:

```ts
@column.encrypted({ equality: true, keyName: 'patients.ssn' })
declare ssn: string
```

`mongo.connection().encryption.clientEncryption` is the API of the driver, to rotate the master key for
example.

MongoDB can also encrypt automatically, from a schema. This needs MongoDB Enterprise or Atlas, and is
configured with `options.autoEncryption`.
