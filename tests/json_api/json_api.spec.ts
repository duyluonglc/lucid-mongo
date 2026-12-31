import { test } from '@japa/runner'
import type { ObjectId } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import { toJsonApi } from '../../src/json_api/main.ts'
import { createTestDatabase } from '../helpers.ts'
import {
  BaseModel,
  belongsTo,
  column,
  computed,
  EmbeddedModel,
  embedsOne,
  hasMany,
  manyToMany,
} from '../../src/orm/main.ts'

class Address extends EmbeddedModel {
  @column()
  declare cityName: string
}

class Author extends BaseModel {
  static override jsonApiType = 'people'

  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare fullName: string

  @column({ serializeAs: null })
  declare password: string

  @embedsOne(() => Address)
  declare address: Address

  @hasMany(() => Article)
  declare articles: any

  @computed()
  get initial() {
    return this.fullName?.[0]
  }
}

class Tag extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare label: string
}

class Article extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare title: string

  @column.objectId({ serializeAs: null })
  declare authorId: ObjectId | null

  @belongsTo(() => Author)
  declare author: any

  @manyToMany(() => Tag)
  declare tags: any
}

async function setup({ cleanup }: Pick<TestContext, 'cleanup'>) {
  const { mongo } = createTestDatabase({ cleanup })
  for (const Model of [Author, Tag, Article]) {
    Model.useDatabase(mongo)
  }

  const author = await Author.create({
    fullName: 'An',
    password: 'secret',
    address: { cityName: 'Hanoi' } as any,
  })
  const [first, second, third] = await Article.createMany([
    { title: 'a', authorId: author.id },
    { title: 'b', authorId: author.id },
    { title: 'c', authorId: null },
  ])
  const tag = await Tag.create({ label: 'news' })
  await (first as any).related('tags').attach(tag)
  await (second as any).related('tags').attach(tag)
  return { author, first, second, third, tag }
}

test.group('JSON:API', () => {
  test('serialize a model with its relationships', async ({ assert, cleanup }) => {
    const { author, first, tag } = await setup({ cleanup })
    const article = await Article.query()
      .where('title', 'a')
      .preload('author' as any)
      .preload('tags' as any)
      .firstOrFail()

    assert.deepEqual(JSON.parse(JSON.stringify(toJsonApi(article))), {
      jsonapi: { version: '1.1' },
      data: {
        type: 'articles',
        id: String(first.id),
        attributes: { title: 'a' },
        relationships: {
          author: { data: { type: 'people', id: String(author.id) } },
          tags: { data: [{ type: 'tags', id: String(tag.id) }] },
        },
      },
      included: [
        {
          type: 'people',
          id: String(author.id),
          attributes: { fullName: 'An', address: { cityName: 'Hanoi' }, initial: 'A' },
        },
        { type: 'tags', id: String(tag.id), attributes: { label: 'news' } },
      ],
    })
  })

  test('include a resource once', async ({ assert, cleanup }) => {
    const { third } = await setup({ cleanup })
    const articles = await Article.query()
      .orderBy('title')
      .preload('author' as any)
      .preload('tags' as any)
    const document = toJsonApi(articles)

    assert.lengthOf(document.data as any[], 3)
    assert.deepEqual(
      document.included!.map(({ type }) => type),
      ['people', 'tags']
    )
    assert.deepEqual((document.data as any[])[2], {
      type: 'articles',
      id: String(third.id),
      attributes: { title: 'c' },
      relationships: { author: { data: null }, tags: { data: [] } },
    })
  })

  test('support circular relationships', async ({ assert, cleanup }) => {
    const { author } = await setup({ cleanup })
    const [article] = await Article.query()
      .where('title', 'a')
      .preload('author.articles.author' as any)
    const document = toJsonApi(article)

    const person = document.included!.find(({ type }) => type === 'people')!
    assert.equal(person.id, String(author.id))
    assert.lengthOf(person.relationships!.articles.data as any[], 2)
    assert.deepEqual(document.included!.map(({ type }) => type).sort(), ['articles', 'people'])
  })

  test('pick the fields of each type', async ({ assert, cleanup }) => {
    await setup({ cleanup })
    const [article] = await Article.query()
      .where('title', 'a')
      .preload('author' as any)
      .preload('tags' as any)
    const document = toJsonApi(article, {
      fields: { articles: ['author'], people: ['fullName'] },
    })

    const data = document.data as any
    assert.notProperty(data, 'attributes')
    assert.deepEqual(Object.keys(data.relationships), ['author'])
    assert.lengthOf(document.included!, 1)
    assert.deepEqual(document.included![0].attributes, { fullName: 'An' })
  })

  test('add links and metadata', async ({ assert, cleanup }) => {
    const { first } = await setup({ cleanup })
    const document = toJsonApi(first, {
      links: { self: '/articles/1' },
      meta: { version: 2 },
      resourceLinks: ({ type, id }) => ({ self: `/${type}/${id}` }),
    })
    assert.deepEqual(document.links, { self: '/articles/1' })
    assert.deepEqual(document.meta, { version: 2 })
    assert.deepEqual((document.data as any).links, { self: `/articles/${first.id}` })
  })

  test('serialize pages', async ({ assert, cleanup }) => {
    await setup({ cleanup })
    const page = await Article.query().orderBy('title').paginate(2, 1)
    const document = toJsonApi(page.baseUrl('/articles'))

    assert.deepEqual(document.meta, { total: 3, perPage: 1, currentPage: 2, lastPage: 3 })
    assert.deepEqual(document.links, {
      self: '/articles?page=2',
      first: '/articles?page=1',
      last: '/articles?page=3',
      prev: '/articles?page=1',
      next: '/articles?page=3',
    })
    assert.equal((document.data as any[])[0].attributes.title, 'b')

    const cursorPage = toJsonApi(await Article.query().cursorPaginate(2))
    assert.lengthOf(cursorPage.data as any[], 2)
    assert.isTrue(cursorPage.meta!.hasMorePages)
  })

  test('serialize nothing', ({ assert }) => {
    assert.isNull(toJsonApi(null).data)
    assert.deepEqual(toJsonApi([]), { jsonapi: { version: '1.1' }, data: [] })
  })

  test('explain what can not be serialized', async ({ assert, cleanup }) => {
    const { mongo } = createTestDatabase({ cleanup })
    class Event extends BaseModel {
      @column({ isPrimary: true })
      declare id: ObjectId

      @column()
      declare type: string
    }
    Event.useDatabase(mongo)

    assert.throws(() => toJsonApi(new Event()), /can not be serialized without a primary key/)
    const event = await Event.create({ type: 'x' })
    assert.throws(() => toJsonApi(event), /"type" of "Event" is reserved by JSON:API/)
    assert.isObject(toJsonApi(event, { fields: { events: [] } }))
  })
})
