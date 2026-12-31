import { test } from '@japa/runner'
import type { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'
import { Database } from '@adonisjs/lucid/database'
import { LoggerFactory } from '@adonisjs/core/factories/logger'
import { AppFactory } from '@adonisjs/core/factories/app'
import { Emitter } from '@adonisjs/core/events'
import { Adapter, BaseModel as LucidModel, column as sqlColumn } from '@adonisjs/lucid/orm'

import { createTestDatabase } from '../helpers.ts'
import { toJsonApi } from '../../src/json_api/main.ts'
import { BaseModel, column } from '../../src/orm/main.ts'
import {
  loadMongo,
  mongoBelongsTo,
  mongoHasMany,
  mongoHasOne,
  relatedMongo,
  sqlBelongsTo,
  sqlHasMany,
  type SqlBelongsTo,
  type SqlHasMany,
} from '../../src/hybrid/main.ts'

class Company extends LucidModel {
  @sqlColumn({ isPrimary: true })
  declare id: number

  @sqlColumn()
  declare name: string

  @mongoHasMany(() => Post)
  declare posts: Post[]

  @mongoHasOne(() => Post)
  declare firstPost: Post | null
}

class Invoice extends LucidModel {
  @sqlColumn({ isPrimary: true })
  declare id: number

  @sqlColumn()
  declare postId: string | null

  @sqlColumn()
  declare total: number

  @mongoBelongsTo(() => Post)
  declare post: Post | null
}

class Post extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare title: string

  @column()
  declare companyId: number | null

  @sqlBelongsTo(() => Company)
  declare company: SqlBelongsTo<typeof Company>

  @sqlHasMany(() => Invoice)
  declare invoices: SqlHasMany<typeof Invoice>
}

async function setup({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const { mongo, queries } = createTestDatabase({ cleanup })
  Post.useDatabase(mongo)

  const app = new AppFactory().create(new URL('./', import.meta.url), () => {})
  await app.init()
  const db = new Database(
    {
      connection: 'sqlite',
      connections: {
        sqlite: {
          client: 'better-sqlite3',
          connection: { filename: ':memory:' },
          useNullAsDefault: true,
          pool: { min: 1, max: 1 },
        },
      },
    },
    new LoggerFactory().create(),
    new Emitter(app as any)
  )
  cleanup(() => db.manager.closeAll())
  LucidModel.$adapter = new Adapter(db)

  await db.connection().schema.createTable('companies', (table) => {
    table.increments('id')
    table.string('name')
  })
  await db.connection().schema.createTable('invoices', (table) => {
    table.increments('id')
    table.string('post_id', 24)
    table.integer('total')
  })

  const [first, second] = await Company.createMany([{ name: 'First' }, { name: 'Second' }])
  const posts = await Post.createMany([
    { title: 'a', companyId: first.id },
    { title: 'b', companyId: first.id },
    { title: 'c', companyId: null },
  ])
  await Invoice.createMany([
    { postId: posts[0].id.toString(), total: 1 },
    { postId: posts[0].id.toString(), total: 5 },
    { postId: posts[1].id.toString(), total: 9 },
    { postId: null, total: 0 },
  ])

  return { first, second, posts, queries }
}

test.group('Hybrid | from MongoDB to SQL', () => {
  test('preload', async ({ assert, cleanup }) => {
    await setup({ cleanup })
    const posts = await Post.query()
      .orderBy('title')
      .preload('company')
      .preload('invoices', (query) => query.where('total', 5).orWhere('total', '>', 8))

    assert.deepEqual(
      posts.map((post) => post.company?.name ?? null),
      ['First', 'First', null]
    )
    assert.deepEqual(
      posts.map((post) => post.invoices.map((invoice) => invoice.total)),
      [[5], [9], []]
    )
    assert.instanceOf(posts[0].company, Company)

    const json = posts[0].serialize({
      relations: { company: { fields: ['name'] }, invoices: { fields: ['total'] } },
    })
    assert.deepEqual(json.company, { name: 'First' })
    assert.deepEqual(json.invoices, [{ total: 5 }])
  })

  test('manage the related models', async ({ assert, cleanup }) => {
    const { posts, second } = await setup({ cleanup })
    const post = posts[2]

    await post.related('invoices').create({ total: 7 })
    assert.lengthOf(await post.related('invoices').query(), 1)
    await post.related('company').associate(second)
    assert.equal((await Post.findOrFail(post.id)).companyId, second.id)
    await post.related('company').dissociate()
    assert.isNull((await Post.findOrFail(post.id)).companyId)
    assert.isEmpty(await post.related('company').query())
  })

  test('explain what is not supported', ({ assert, cleanup }) => {
    createTestDatabase({ cleanup })
    assert.throws(() => Post.query().has('company'), /can not be used to filter or count/)
  })
})

test.group('Hybrid | from SQL to MongoDB', () => {
  test('load', async ({ assert, cleanup }) => {
    const { queries } = await setup({ cleanup })
    const companies = await Company.query().orderBy('id')
    queries.length = 0
    await loadMongo(companies, 'posts', (query) => query.orderBy('title', 'desc').select('title'))

    assert.lengthOf(queries, 1)
    assert.deepEqual(
      companies.map((company) => company.posts.map((post) => post.title)),
      [['b', 'a'], []]
    )
    assert.instanceOf(companies[0].posts[0], Post)
    assert.equal(JSON.parse(JSON.stringify(companies[0])).posts[0].title, 'b')
    assert.notProperty(JSON.parse(JSON.stringify(await Company.firstOrFail())), 'posts')

    await loadMongo(companies, 'firstPost')
    assert.equal(companies[0].firstPost!.title, 'a')
    assert.isNull(companies[1].firstPost)
  })

  test('load the owner with an id stored as a string', async ({ assert, cleanup }) => {
    await setup({ cleanup })
    const invoices = await Invoice.query().orderBy('id')
    await loadMongo(invoices, 'post')
    assert.deepEqual(
      invoices.map((invoice) => invoice.post?.title ?? null),
      ['a', 'a', 'b', null]
    )
    await loadMongo([] as Invoice[], 'post')
  })

  test('query and create', async ({ assert, cleanup }) => {
    const { second } = await setup({ cleanup })
    const post = await relatedMongo(second, 'posts').create({ title: 'new' })
    assert.equal(post.companyId, second.id)
    assert.equal(await relatedMongo(second, 'posts').query().where('title', 'new').count(), 1)

    second.name = 'Changed'
    await loadMongo(second, 'posts')
    await second.save()
    assert.equal((await Company.findOrFail(second.id)).name, 'Changed')
  })

  test('serialize to JSON:API', async ({ assert, cleanup }) => {
    const { first, second } = await setup({ cleanup })
    const companies = [first, second]
    await loadMongo(companies, 'posts')
    const document = toJsonApi(companies)
    const [resource, empty] = document.data as any[]

    assert.equal(resource.type, 'companies')
    assert.equal(resource.id, String(first.id))
    assert.lengthOf(resource.relationships.posts.data, 2)
    assert.notProperty(resource.attributes, 'posts')
    assert.deepEqual(empty.relationships.posts.data, [])
    assert.lengthOf(document.included!, 2)

    const post = await Post.query().where('title', 'a').preload('company').firstOrFail()
    assert.equal(toJsonApi(post).included![0].type, 'companies')
  })

  test('reject unknown relationships', async ({ assert, cleanup }) => {
    const { second } = await setup({ cleanup })
    await assert.rejects(
      () => loadMongo(second, 'name'),
      '"name" is not defined as a relationship on "Company" model'
    )
  })
})
