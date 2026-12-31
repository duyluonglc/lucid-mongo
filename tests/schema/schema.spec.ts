import { test } from '@japa/runner'
import type { TestContext } from '@japa/runner/core'

import { createTestDatabase, MONGO_URL } from '../helpers.ts'
import type { QueryClient } from '../../src/client/query_client.ts'
import { BaseSchema, type SchemaBuilder } from '../../src/schema/main.ts'

async function serverOlderThan(major: number, minor: number = 0) {
  const { MongoDatabase } = await import('../../src/database/main.ts')
  const mongo = new MongoDatabase(
    { connection: 'primary', connections: { primary: { url: MONGO_URL } } },
    { async emit() {} }
  )
  const version = await mongo.connection().serverVersion()
  await mongo.close()
  return version[0] < major || (version[0] === major && version[1] < minor)
}

function setup({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const { mongo, queries } = createTestDatabase({ cleanup })
  const client = mongo.connection().queryClient

  const migrate = async (callback: (schema: SchemaBuilder, db: QueryClient) => void) => {
    class Migration extends BaseSchema {
      override async up() {
        callback(this.schema, this.db)
      }
    }
    await new Migration(client).execUp()
  }

  const info = async (name: string) => {
    const [collection] = await client.db.listCollections({ name }).toArray()
    return collection as any
  }
  const indexes = async (name: string) =>
    (await client.collection(name).listIndexes().toArray()) as any[]
  const index = async (name: string, indexName: string) =>
    (await indexes(name)).find((item) => item.name === indexName)
  const insert = (name: string, document: object) =>
    client.collection(name).insertOne({ ...document })

  return { client, queries, migrate, info, indexes, index, insert }
}

test.group('Schema | validator', () => {
  test('create a collection with a validator', async ({ assert, cleanup }) => {
    const { migrate, insert, info } = setup({ cleanup })

    await migrate((schema) => {
      schema.createCollection('users', (users) => {
        users.string('name').required().minLength(2).maxLength(20).description('Full name')
        users
          .string('nickname')
          .nullable()
          .pattern(/^[a-z]+$/)
        users.int('age').min(0).max(150)
        users.number('score')
        users.enum('role', ['admin', 'user']).nullable()
        users.array('tags', (items) => items.string().maxLength(3)).maxLength(2)
        users.object('address', (address) => {
          address.string('city').required()
          address.additionalProperties(false)
        })
        users.date('born_at')
        users.objectId('team_id')
        users.boolean('active')
        users.decimal('balance')
        users.long('visits')
        users.double('ratio')
        users.binary('avatar')
        users.uuid('token')
        users.any('meta')
        users.additionalProperties(false)
      })
    })

    await insert('users', {
      name: 'An',
      nickname: null,
      age: 20,
      score: 1.5,
      role: null,
      tags: ['a'],
      address: { city: 'Hue' },
    })

    for (const invalid of [
      {},
      { name: 'A' },
      { name: 'An', nickname: 'A1' },
      { name: 'An', age: 200 },
      { name: 'An', age: 1.5 },
      { name: 'An', role: 'root' },
      { name: 'An', tags: ['abcd'] },
      { name: 'An', tags: ['a', 'b', 'c'] },
      { name: 'An', address: {} },
      { name: 'An', address: { city: 'Hue', zip: 1 } },
      { name: 'An', unknown: 1 },
    ]) {
      await assert.rejects(() => insert('users', invalid), /validation/i)
    }

    const { options } = await info('users')
    assert.deepEqual(options.validator.$jsonSchema.required, ['name'])
    assert.deepEqual(options.validator.$jsonSchema.properties._id, {})
  })

  test('a collection without fields has no validator', async ({ assert, cleanup }) => {
    const { migrate, info } = setup({ cleanup })
    await migrate((schema) => schema.createCollection('logs'))
    assert.notProperty((await info('logs')).options, 'validator')
  })

  test('merge the fields with the existing validator', async ({ assert, cleanup }) => {
    const { migrate, info, insert } = setup({ cleanup })

    await migrate((schema) => {
      schema.createCollection('users', (users) => {
        users.string('name').required()
        users.string('email').required()
        users.string('legacy').required()
        users.additionalProperties(false)
      })
    })
    await migrate((schema) => {
      schema.alterCollection('users', (users) => {
        users.int('age').required()
        users.string('email')
        users.dropField('legacy')
        users.validation({ level: 'moderate', action: 'error' })
      })
    })

    const { options } = await info('users')
    const validator = options.validator.$jsonSchema
    assert.sameMembers(Object.keys(validator.properties), ['_id', 'name', 'email', 'age'])
    assert.sameMembers(validator.required, ['name', 'age'])
    assert.isFalse(validator.additionalProperties)
    assert.equal(options.validationLevel, 'moderate')

    await insert('users', { name: 'An', age: 1 })
    await assert.rejects(() => insert('users', { name: 'An' }), /validation/i)
  })

  test('change the validation without touching the schema', async ({ assert, cleanup }) => {
    const { migrate, info } = setup({ cleanup })
    await migrate((schema) => {
      schema.createCollection('users', (users) => users.string('name'))
      schema.alterCollection('users', (users) => users.validation({ action: 'warn' }))
    })

    const { options } = await info('users')
    assert.equal(options.validationAction, 'warn')
    assert.property(options.validator.$jsonSchema.properties, 'name')
  })

  test('use a raw schema', async ({ assert, cleanup }) => {
    const { migrate, insert } = setup({ cleanup })
    await migrate((schema) => {
      schema.createCollection('users', (users) => {
        users.jsonSchema({ required: ['name'] })
        users.int('age')
      })
    })

    await insert('users', { name: 'An', age: 1 })
    await assert.rejects(() => insert('users', { age: 1 }), /validation/i)
    await assert.rejects(() => insert('users', { name: 'An', age: 'one' }), /validation/i)
  })
})

test.group('Schema | indexes', () => {
  test('create the indexes', async ({ assert, cleanup }) => {
    const { migrate, index } = setup({ cleanup })

    await migrate((schema) => {
      schema.createCollection('places', (places) => {
        places.string('slug').unique()
        places.object('owner', (owner) => owner.string('email').index({ sparse: true }))
        places.array('items', (items) => items.object((item) => item.string('sku').index()))
        places.index(['city', 'name'])
        places.index({ rank: -1 }, { name: 'by_rank' })
        places.unique('code', { partial: { code: { $exists: true } } })
        places.ttl('expires_at', { seconds: 60 })
        places.text({ title: 10, body: 1 })
        places.geo('location')
        places.hashed('shard')
        places.wildcard('attributes')
      })
      schema.createCollection('posts', (posts) => {
        posts.text(['title', 'body'])
        posts.wildcard()
      })
    })

    assert.isTrue((await index('places', 'slug_1')).unique)
    assert.isTrue((await index('places', 'owner.email_1')).sparse)
    assert.exists(await index('places', 'items.sku_1'))
    assert.deepEqual((await index('places', 'city_1_name_1')).key, { city: 1, name: 1 })
    assert.deepEqual((await index('places', 'by_rank')).key, { rank: -1 })
    assert.exists((await index('places', 'code_1')).partialFilterExpression)
    assert.equal((await index('places', 'expires_at_1')).expireAfterSeconds, 60)
    assert.deepEqual((await index('places', 'title_text_body_text')).weights, {
      body: 1,
      title: 10,
    })
    assert.exists(await index('places', 'location_2dsphere'))
    assert.exists(await index('places', 'shard_hashed'))
    assert.exists(await index('places', 'attributes.$**_1'))
    assert.exists(await index('posts', '$**_1'))
  })

  test('hide, unhide and drop indexes', async ({ assert, cleanup }) => {
    const { migrate, index, indexes } = setup({ cleanup })

    await migrate((schema) => {
      schema.createCollection('users', (users) => {
        users.index('a')
        users.index(['b', 'c'], { name: 'custom' })
        users.index('d', { name: 'other' })
        users.text('title')
      })
      schema.alterCollection('users', (users) => users.hideIndex('a_1'))
    })
    assert.isTrue((await index('users', 'a_1')).hidden)

    await migrate((schema) => {
      schema.alterCollection('users', (users) => users.unhideIndex('a_1'))
    })
    assert.notOk((await index('users', 'a_1')).hidden)

    await migrate((schema) => {
      schema.alterCollection('users', (users) => {
        users.dropIndex('a')
        users.dropIndex(['b', 'c'])
        users.dropIndex('other')
        users.dropIndex({ title: 'text' })
      })
    })
    assert.deepEqual(
      (await indexes('users')).map(({ name }) => name),
      ['_id_']
    )
  })

  test('send the search index commands', async ({ assert, cleanup }) => {
    const { migrate, queries, client } = setup({ cleanup })
    await client.db.createCollection('posts')

    /**
     * The test server has no search process, only the command is checked
     */
    const run = async (callback: (schema: SchemaBuilder) => void) => {
      await migrate(callback).catch(() => {})
      return queries.at(-1)!
    }

    const search = await run((schema) =>
      schema.alterCollection('posts', (posts) => {
        posts.searchIndex('default', { mappings: { dynamic: true } })
      })
    )
    assert.equal(search.operation, 'createSearchIndex')
    assert.deepEqual(search.command, {
      name: 'default',
      definition: { mappings: { dynamic: true } },
    })

    const vector = await run((schema) =>
      schema.alterCollection('posts', (posts) => {
        posts.vectorSearchIndex('embedding', {
          dimensions: 3,
          similarity: 'cosine',
          quantization: 'scalar',
          filters: ['lang'],
        })
      })
    )
    assert.deepEqual(vector.command, {
      name: 'embedding_vector',
      type: 'vectorSearch',
      definition: {
        fields: [
          {
            type: 'vector',
            path: 'embedding',
            numDimensions: 3,
            similarity: 'cosine',
            quantization: 'scalar',
          },
          { type: 'filter', path: 'lang' },
        ],
      },
    })

    const drop = await run((schema) =>
      schema.alterCollection('posts', (posts) => posts.dropSearchIndex('default'))
    )
    assert.equal(drop.operation, 'dropSearchIndex')
    assert.deepEqual(drop.command, { name: 'default' })
  })
})

test.group('Schema | data and collections', () => {
  test('change the existing documents despite the validator', async ({ assert, cleanup }) => {
    const { migrate, client, insert } = setup({ cleanup })

    await migrate((schema) => {
      schema.createCollection('users', (users) => {
        users.string('name').required()
        users.string('old')
        users.additionalProperties(false)
      })
    })
    await insert('users', { name: 'An', old: 'x' })

    await migrate((schema) => {
      schema.alterCollection('users', (users) => {
        users.renameField('name', 'full_name')
        users.unsetField('old')
        users.setField('status', 'active')
        users.dropField('name')
        users.dropField('old')
        users.string('full_name').required()
        users.string('status').required()
        users.unique('full_name')
      })
    })

    const document = await client.collection('users').findOne({}, { projection: { _id: 0 } })
    assert.deepEqual(document, { full_name: 'An', status: 'active' })
  })

  test('run the changes and the deferred callbacks in order', async ({ assert, cleanup }) => {
    const { migrate } = setup({ cleanup })
    const seen: boolean[] = []

    await migrate((schema, db) => {
      const exists = async () => void seen.push(await schema.hasCollection('a'))
      schema.defer(exists)
      schema.createCollection('a')
      schema.defer(exists)
      schema.renameCollection('a', 'b')
      schema.defer(async () => void (await db.from('b').insert({ n: 1 })))
      schema.defer(exists)
    })

    assert.deepEqual(seen, [false, true, false])
  })

  test('create, drop and inspect collections', async ({ assert, cleanup }) => {
    const { migrate, client } = setup({ cleanup })

    await migrate((schema) => {
      schema.createCollectionIfNotExists('a', (a) => a.index('x'))
      schema.createCollectionIfNotExists('a', (a) => a.index('y'))
      schema.dropCollectionIfExists('missing')
      schema.raw({ create: 'raw_one' })
    })

    await migrate((schema) => {
      schema.defer(async () => {
        assert.isTrue(await schema.hasCollection('a'))
        assert.isTrue(await schema.hasCollection('raw_one'))
        assert.isTrue(await schema.hasIndex('a', 'x_1'))
        assert.isTrue(await schema.hasIndex('a', ['x']))
        assert.isFalse(await schema.hasIndex('a', 'y'))
        assert.isFalse(await schema.hasIndex('missing', 'y'))
      })
      schema.dropCollection('a')
    })

    assert.deepEqual(await client.db.listCollections({ name: 'a' }).toArray(), [])
    await assert.rejects(() => migrate((schema) => schema.dropCollection('a')), /does not exist/)
  })

  test('capped, collation and raw options', async ({ assert, cleanup }) => {
    const { migrate, info } = setup({ cleanup })
    await migrate((schema) => {
      schema.createCollection('logs', (logs) => logs.capped({ size: 4096, max: 2 }))
      schema.createCollection('names', (names) => {
        names.collation({ locale: 'vi' })
        names.options({ validationLevel: 'moderate' })
      })
    })

    assert.include((await info('logs')).options, { capped: true, max: 2 })
    assert.equal((await info('names')).options.collation.locale, 'vi')
    assert.equal((await info('names')).options.validationLevel, 'moderate')
  })

  test('reject creation options when altering', async ({ assert, cleanup }) => {
    const { migrate } = setup({ cleanup })

    await assert.rejects(
      () => migrate((schema) => schema.alterCollection('a', (a) => a.capped({ size: 1 }))),
      /when the collection is created/
    )
    await assert.rejects(
      () =>
        migrate((schema) => schema.alterCollection('a', (a) => a.timeSeries({ timeField: 'at' }))),
      /when the collection is created/
    )
  })

  test('time series collection', async ({ assert, cleanup }) => {
    const { migrate, info } = setup({ cleanup })
    await migrate((schema) => {
      schema.createCollection('metrics', (metrics) => {
        metrics.timeSeries({ timeField: 'at', metaField: 'sensor', expireAfterSeconds: 60 })
      })
      schema.alterCollection('metrics', (metrics) => {
        metrics.timeSeries({ expireAfterSeconds: 120 })
      })
    })

    const { type, options } = await info('metrics')
    assert.equal(type, 'timeseries')
    assert.equal(Number(options.expireAfterSeconds), 120)
  }).skip(() => serverOlderThan(5), 'Requires MongoDB 5.0')

  test('clustered collection', async ({ assert, cleanup }) => {
    const { migrate, info } = setup({ cleanup })
    await migrate((schema) => {
      schema.createCollection('events', (events) => events.clustered({ name: 'by_id' }))
    })
    assert.equal((await info('events')).options.clusteredIndex.name, 'by_id')
  }).skip(() => serverOlderThan(5, 3), 'Requires MongoDB 5.3')

  test('change stream pre and post images', async ({ assert, cleanup }) => {
    const { migrate, info } = setup({ cleanup })
    await migrate((schema) => {
      schema.createCollection('a', (a) => a.changeStreamPreAndPostImages())
      schema.createCollection('b')
      schema.alterCollection('b', (b) => b.changeStreamPreAndPostImages())
    })

    assert.isTrue((await info('a')).options.changeStreamPreAndPostImages.enabled)
    assert.isTrue((await info('b')).options.changeStreamPreAndPostImages.enabled)
  }).skip(() => serverOlderThan(6), 'Requires MongoDB 6.0')
})
