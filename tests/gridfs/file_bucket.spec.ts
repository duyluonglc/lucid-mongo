import { test } from '@japa/runner'
import { ObjectId } from 'mongodb'
import { Readable } from 'node:stream'

import { createTestDatabase } from '../helpers.ts'

test.group('FileBucket', () => {
  test('store, read, rename and delete', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const bucket = mongo.bucket('photos')

    const id = await bucket.upload('a.txt', 'hello world', { metadata: { userId: 1 } })
    assert.instanceOf(id, ObjectId)
    assert.equal((await bucket.read(id.toString())).toString(), 'hello world')
    assert.equal((await bucket.read(id, { start: 6, end: 11 })).toString(), 'world')

    const file = await bucket.files().where('metadata.userId', 1).firstOrFail()
    assert.equal(file.length, 11)

    await bucket.rename(id, 'b.txt')
    assert.equal((await bucket.find(id))!.filename, 'b.txt')
    await bucket.delete(id)
    assert.isNull(await bucket.find(id))
    await assert.rejects(() => bucket.read(id), /FileNotFound/)
  })

  test('remove the chunks when the source fails', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const source = Readable.from(
      (async function* () {
        yield Buffer.alloc(300 * 1024)
        throw new Error('broken')
      })()
    )

    await assert.rejects(() => mongo.bucket().upload('a', source), 'broken')
    assert.equal(await mongo.from('fs.files').count(), 0)
    assert.equal(await mongo.from('fs.chunks').count(), 0)
  })
})
