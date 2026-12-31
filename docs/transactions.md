# Transactions

Transactions need a replica set or a sharded cluster. A single node replica set is enough for
development. Otherwise the first operation throws `E_TRANSACTION_UNSUPPORTED`.

## Managed

Commits when the callback returns, rolls back when it throws.

```ts
import mongo from 'lucid-mongo/services/mongo'

const order = await mongo.transaction(async (trx) => {
  await trx.from('stock').where('sku', 'A1').decrement('quantity')
  return trx.from('orders').insert({ sku: 'A1' })
})
```

Also `mongo.connection('name').transaction(...)` and `Model.transaction(...)`. The second argument
takes the options of the driver, such as `{ writeConcern: { w: 'majority' } }`.

## Manual

```ts
const trx = await mongo.transaction()
try {
  await trx.from('users').insert({ name: 'virk' })
  await trx.commit()
} catch (error) {
  await trx.rollback()
  throw error
}
```

## Retries and side effects

MongoDB may ask to retry a transaction, so **the managed callback can run more than once**.

- Do not send emails or call other services inside it. Register them with `after`:

```ts
await mongo.transaction(async (trx) => {
  await trx.from('users').insert({ name: 'virk' })
  trx.after('commit', () => mailer.send('welcome'))
  trx.after('rollback', () => logger.info('cancelled'))
})
```

  Callbacks of an attempt that is retried are dropped.
- Create and read model instances inside the callback. A model created outside and saved inside is
  marked as saved by the first attempt, and is not inserted again on a retry.

Manual transactions are not retried.

## Models

Pass the transaction with `client`, or call `useTransaction`:

```ts
await User.transaction(async (trx) => {
  const user = await User.create({ fullName: 'Virk' }, { client: trx })
  await user.related('posts').create({ title: 'Hello' }) // uses the transaction
  const posts = await Post.query({ client: trx }).where('userId', user.id)

  const other = await User.findOrFail(user.id, { client: trx })
  other.useTransaction(trx)
  await other.delete()
  return posts
})
```

A model read with `client` keeps using the transaction until it is completed. A query without
`client` runs outside of it, and does not see its changes.

Operations of the driver need the session:

```ts
await mongo.transaction(async (trx) => {
  await trx.collection('users').insertOne({ name: 'a' }, { session: trx.session })
})
```

`trx.db` and `trx.collection()` do not add it. GridFS does not support transactions.

## Limits

- No nested transactions: `trx.transaction()` throws `E_NESTED_TRANSACTION`.
- No parallel operations on one transaction. Do not use `Promise.all` with `trx`. Preloads run one
  after the other inside a transaction.
- A failed operation, such as a unique violation, aborts the transaction. So `firstOrCreate` rethrows
  the error inside one.
- MongoDB stops a transaction after 60 seconds by default.
- Creating indexes is not allowed inside a transaction.

## Sessions

A session gives guarantees without a transaction. Reads see the writes made before by the same
session, even on a secondary:

```ts
await mongo.withSession(async (client) => {
  await client.from('users').insert({ email: 'a@example.com' })
  await client.from('users').readPreference('secondary').where('email', 'a@example.com')
  const users = await User.query({ client })
})
```

With `{ snapshot: true }`, all the reads see the database at the same point in time. It is read only,
and requires MongoDB 5.
