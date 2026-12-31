/*
 * An application without AdonisJS. "scripts/test_standalone.ts" compiles and
 * runs it with the packed version of the package
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import vine from '@vinejs/vine'
import type { ObjectId } from 'mongodb'
import type { DateTime } from 'luxon'

import { MongoDatabase } from 'lucid-mongo/database'
import { BaseModel, belongsTo, column, hasMany } from 'lucid-mongo/orm'
import { defineValidationRules } from 'lucid-mongo/vine'
import { Factory } from 'lucid-mongo/factories'
import { toJsonApi } from 'lucid-mongo/json_api'
import type { BelongsTo, HasMany } from 'lucid-mongo/types/relations'
import type {} from 'lucid-mongo/types/vine'

class User extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column()
  declare email: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @hasMany(() => Post)
  declare posts: HasMany<typeof Post>
}

class Post extends BaseModel {
  @column({ isPrimary: true })
  declare id: ObjectId

  @column.objectId()
  declare userId: ObjectId

  @column()
  declare title: string

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}

const url = process.env.MONGO_URL!
const config = {
  connection: 'main',
  connections: { main: { url, database: `lucid_mongo_standalone_${process.pid}`, debug: true } },
}

const emitter = new EventEmitter()
const operations: string[] = []
emitter.on('mongo:query', (query) => operations.push(query.operation))

const mongo = new MongoDatabase(config, emitter)
BaseModel.useDatabase(mongo)
defineValidationRules(mongo)

try {
  const user = await User.create({ email: 'foo@example.com' })
  await user.related('posts').createMany([{ title: 'One' }, { title: 'Two' }])

  const found = await User.query()
    .whereHas('posts', (q) => q.where('title', 'One'))
    .preload('posts')
  assert.equal(found.length, 1)
  assert.deepEqual(
    found[0].posts.map((post) => post.title),
    ['One', 'Two']
  )
  assert.ok(found[0].createdAt.isValid)

  await mongo.transaction(async (trx) => {
    await User.create({ email: 'bar@example.com' }, { client: trx })
  })
  assert.equal((await mongo.from('users')).length, 2)
  assert.ok(operations.length > 0)

  const validator = vine.compile(
    vine.object({ email: vine.string().mongoUnique({ collection: 'users' }) })
  )
  await validator.validate({ email: 'new@example.com' })
  await assert.rejects(validator.validate({ email: 'foo@example.com' }))

  const PostFactory = Factory.define(Post, () => ({ title: 'Made' })).build()
  assert.ok((await PostFactory.create()).id)
  assert.ok(await toJsonApi(user))

  // The emitter is optional
  const other = new MongoDatabase(config)
  assert.equal((await other.from('users')).length, 2)
  await other.close()
} finally {
  await mongo.connection().db.dropDatabase()
  await mongo.close()
}

console.log('The package works without AdonisJS')
