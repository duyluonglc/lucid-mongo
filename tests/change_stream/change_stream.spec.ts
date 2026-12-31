import { test } from '@japa/runner'
import type { ObjectId } from 'mongodb'

import { createTestDatabase } from '../helpers.ts'
import { BaseModel, column } from '../../src/orm/main.ts'
import type { ModelChange } from '../../src/change_stream/main.ts'

function createModel({ cleanup }: { cleanup: any }) {
  const { mongo } = createTestDatabase({ cleanup })
  class User extends BaseModel {
    @column({ isPrimary: true })
    declare id: ObjectId

    @column()
    declare fullName: string
  }
  User.useDatabase(mongo)
  return User
}

test.group('Change stream', () => {
  test('receive models', async ({ assert, cleanup }) => {
    const User = createModel({ cleanup })
    const stream = await User.watch().start()

    const user = await User.create({ fullName: 'An' })
    user.fullName = 'Binh'
    await user.save()
    await user.delete()

    const changes: ModelChange<InstanceType<typeof User>>[] = []
    for await (const change of stream) {
      changes.push(change)
      if (changes.length === 3) {
        break
      }
    }

    assert.deepEqual(
      changes.map((change) => change.operation),
      ['insert', 'update', 'delete']
    )
    assert.instanceOf(changes[0].model, User)
    assert.equal(changes[0].model!.fullName, 'An')
    assert.deepEqual(changes[1].updatedFields, { full_name: 'Binh' })
    assert.isNull(changes[2].model)
    assert.isTrue((changes[2].id as ObjectId).equals(user.id))
  })

  test('filter and resume', async ({ assert, cleanup }) => {
    const User = createModel({ cleanup })
    const options = { operations: ['insert' as const] }
    const first = await User.watch(options).start()
    await User.createMany([{ fullName: 'A' }, { fullName: 'B' }, { fullName: 'C' }])

    let resumeAfter: unknown
    for await (const change of first) {
      resumeAfter = change.resumeToken
      break
    }

    const second = User.watch({
      ...options,
      resumeAfter,
      where: (query) => query.where('fullName', 'C'),
    })
    for await (const change of second) {
      assert.equal(change.model!.fullName, 'C')
      break
    }
  })

  test('end the loop when the stream is closed', async ({ assert, cleanup }) => {
    const User = createModel({ cleanup })
    const stream = await User.watch().start()
    const start = performance.now()
    setTimeout(() => stream.close(), 100)

    const changes: unknown[] = []
    for await (const change of stream) {
      changes.push(change)
    }
    assert.isEmpty(changes)
    assert.isBelow(performance.now() - start, 800)
  })
})
