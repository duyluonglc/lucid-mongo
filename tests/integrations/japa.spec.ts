import { test } from '@japa/runner'
import { AssertionError } from 'node:assert'
import type { ObjectId } from 'mongodb'

import { createApp } from './app.ts'
import { BaseModel, column } from '../../src/orm/main.ts'
import { mongoAssertions } from '../../src/integrations/japa.ts'

class Post extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare title: string
}

test.group('Japa assertions', () => {
  test('assert on documents and models', async (context) => {
    const { assert } = context
    const { app, mongo } = await createApp(context)
    Post.useDatabase(mongo)
    mongoAssertions(app)({} as any)

    const assertions = context.mongo
    await assertions.assertEmpty('posts')
    const post = await Post.create({ title: 'a' })
    await Post.create({ title: 'a' })

    await assertions.assertHas('posts', { title: 'a' })
    await assertions.assertHas('posts', { title: 'a' }, 2)
    await assertions.assertMissing('posts', { title: 'b' })
    await assertions.assertCount('posts', 2)
    await assertions.assertModelExists(post)
    await assertions.connection('primary').assertCount('posts', 2)

    await assert.rejects(() => assertions.assertHas('posts', { title: 'b' }), AssertionError)
    await assert.rejects(() => assertions.assertHas('posts', { title: 'a' }, 1), AssertionError)
    await assert.rejects(() => assertions.assertMissing('posts', { title: 'a' }), AssertionError)
    await assert.rejects(() => assertions.assertCount('posts', 1), AssertionError)
    await assert.rejects(() => assertions.assertEmpty('posts'), AssertionError)
    await assert.rejects(() => assertions.assertModelMissing(post), AssertionError)

    await post.delete()
    await assertions.assertModelMissing(post)
    await assert.rejects(() => assertions.assertModelExists(post), AssertionError)
  })
})
