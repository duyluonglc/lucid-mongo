import { test } from '@japa/runner'
import { setTimeout as wait } from 'node:timers/promises'
import type { Collection, ObjectId } from 'mongodb'

import { SchemaBuilder } from '../../src/schema/schema_builder.ts'
import { createTestDatabase } from '../helpers.ts'
import { BaseModel, column } from '../../src/orm/main.ts'

/**
 * Needs a server with MongoDB Search:
 *
 *   docker compose --profile search up -d --wait search
 *   MONGO_SEARCH_URL="mongodb://localhost:27020/?directConnection=true" npm run quick:test
 */
const SEARCH_URL = process.env.MONGO_SEARCH_URL

async function waitForIndexes(collection: Collection<any>) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const indexes: any[] = await collection.listSearchIndexes().toArray()
    if (indexes.length && indexes.every((index) => index.queryable)) {
      return
    }
    await wait(500)
  }
  throw new Error('The search indexes are not ready')
}

test.group('Search | compile', () => {
  test('start with the search', ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const query = mongo
      .from('posts')
      .where('published', true)
      .search({ text: { path: 'title', query: 'coffee' } }, { index: 'titles' })
      .limit(5)

    assert.deepEqual((query.toMQL() as any).pipeline, [
      { $search: { index: 'titles', text: { path: 'title', query: 'coffee' } } },
      { $set: { score: { $meta: 'searchScore' } } },
      { $match: { published: true } },
      { $limit: 5 },
    ])
    assert.throws(() => query.search({}), /A query supports a single search/)
  })

  test('filter a vector search', ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    const query = mongo.from('posts').vectorSearch('embedding', [1, 2], {
      limit: 5,
      filter: (builder) => builder.where('language', 'vi'),
      scoreAs: false,
    })

    assert.deepEqual((query.toMQL() as any).pipeline, [
      {
        $vectorSearch: {
          index: 'embedding_vector',
          path: 'embedding',
          queryVector: [1, 2],
          limit: 5,
          numCandidates: 100,
          filter: { language: 'vi' },
        },
      },
    ])
  })
})

test.group('Search | execute', (group) => {
  group.each.timeout(90_000)

  test('find models', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup }, SEARCH_URL)
    class Post extends BaseModel {
      @column({ isPrimary: true })
      declare id: ObjectId

      @column()
      declare title: string

      @column()
      declare language: string

      @column.vector()
      declare embedding: number[]
    }
    Post.useDatabase(mongo)

    await Post.createMany([
      { title: 'Vietnamese coffee', language: 'en', embedding: [1, 0] },
      { title: 'Green tea', language: 'en', embedding: [0, 1] },
      { title: 'Coffee', language: 'vi', embedding: [0.9, 0.1] },
    ])
    await Post.$collection().createSearchIndexes([
      { name: 'default', definition: { mappings: { dynamic: true } } },
      {
        name: 'embedding_vector',
        type: 'vectorSearch',
        definition: {
          fields: [
            { type: 'vector', path: 'embedding', numDimensions: 2, similarity: 'cosine' },
            { type: 'filter', path: 'language' },
          ],
        },
      },
    ])
    await waitForIndexes(Post.$collection())

    const search = () => Post.query().search({ text: { path: 'title', query: 'coffee' } })
    const found = await search()
    assert.lengthOf(found, 2)
    assert.isAbove(found[0].$extras.score, 0)
    assert.equal(await search().where('language', 'vi').count(), 1)

    await new SchemaBuilder(mongo.connection().queryClient)
      .alterCollection('posts', (collection) => {
        collection.updateSearchIndex('default', {
          mappings: { dynamic: false, fields: { language: { type: 'token' } } },
        })
      })
      .run()
    const indexes: any[] = await Post.$collection().listSearchIndexes('default').toArray()
    assert.isFalse(indexes[0].latestDefinition.mappings.dynamic)

    const closest = await Post.query().vectorSearch('embedding', [1, 0], { limit: 2 })
    assert.deepEqual(
      closest.map((post) => post.title),
      ['Vietnamese coffee', 'Coffee']
    )

    const filtered = await Post.query().vectorSearch('embedding', [1, 0], {
      limit: 2,
      exact: true,
      filter: (query) => query.where('language', 'vi'),
    })
    assert.deepEqual(
      filtered.map((post) => post.title),
      ['Coffee']
    )
  }).skip(!SEARCH_URL, 'Needs a server with MongoDB Search')
})
