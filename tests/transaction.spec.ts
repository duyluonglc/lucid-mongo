import { test } from '@japa/runner'
import { MongoServerError } from 'mongodb'

import { QueryClient } from '../src/client/query_client.ts'
import { createTestDatabase } from './helpers.ts'

test.group('Transaction', () => {
  test('commit and run the callbacks', async ({ assert, cleanup }) => {
    const { mongo, queries } = createTestDatabase({ cleanup })
    const events: string[] = []

    const result = await mongo.transaction(async (trx) => {
      trx.after('commit', () => events.push('commit')).after('rollback', () => events.push('no'))
      await trx.from('users').insert({ name: 'A' })
      assert.equal(await trx.from('users').count(), 1)
      assert.equal(await mongo.from('users').count(), 0, 'not visible outside')
      return 'done'
    })

    assert.equal(result, 'done')
    assert.deepEqual(events, ['commit'])
    assert.equal(await mongo.from('users').count(), 1)
    assert.isTrue(queries[0].inTransaction)
  })

  test('rollback when the callback fails', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const events: string[] = []

    await assert.rejects(
      () =>
        mongo.transaction(async (trx) => {
          trx.after('rollback', () => events.push('rollback'))
          await trx.from('users').insert({ name: 'A' })
          throw new Error('stop')
        }),
      'stop'
    )
    assert.deepEqual(events, ['rollback'])
    assert.equal(await mongo.from('users').count(), 0)
  })

  test('drop the callbacks of the attempts that are retried', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await mongo.from('counters').insert({ name: 'a', value: 0 })
    let attempts = 0
    let commits = 0

    await mongo.transaction(async (trx) => {
      attempts++
      trx.after('commit', () => commits++)
      await trx.from('counters').where('name', 'a').first()
      if (attempts === 1) {
        await mongo.from('counters').where('name', 'a').increment('value')
      }
      await trx.from('counters').where('name', 'a').increment('value')
    })

    assert.equal(attempts, 2)
    assert.equal(commits, 1)
    assert.equal((await mongo.from('counters').first())?.value, 2)
  })

  test('complete a transaction by hand', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })

    const first = await mongo.transaction()
    await first.from('users').insert({ name: 'A' })
    await first.rollback()
    assert.isTrue(first.isCompleted)

    const second = await mongo.transaction()
    await second.from('users').insert({ name: 'B' })
    await second.commit()
    await second.rollback()
    assert.deepEqual(await mongo.from('users').pluck('name'), ['B'])
  })

  test('reject nested transactions', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    await assert.rejects(
      () => mongo.transaction((trx) => trx.transaction()),
      'MongoDB does not support nested transactions'
    )
  })

  test('explain that the server does not support transactions', ({ assert }) => {
    const messages = [
      'Transaction numbers are only allowed on a replica set member or mongos',
      'This MongoDB deployment does not support retryable writes. Please add retryWrites=false to your connection string.',
    ]

    for (const message of messages) {
      const error = QueryClient.normalizeError(new MongoServerError({ message }))
      assert.propertyVal(error, 'code', 'E_TRANSACTION_UNSUPPORTED')
    }
  })
})
