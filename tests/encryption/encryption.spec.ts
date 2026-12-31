import { test } from '@japa/runner'
import { inspect } from 'node:util'
import { randomBytes } from 'node:crypto'
import type { ObjectId } from 'mongodb'
import { Binary, BSON, MongoClient } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import { Connection } from '../../src/connection/index.ts'
import { createEmitter, createTestDatabase, MONGO_URL } from '../helpers.ts'
import { SchemaBuilder } from '../../src/schema/schema_builder.ts'
import { truncateDatabase, wipeDatabase } from '../../src/migration/main.ts'
import { BaseModel, column, EmbeddedModel, embedsOne, hasMany } from '../../src/orm/main.ts'

const localKey = randomBytes(96).toString('base64')
const SECRET = '012-345-678'

async function isBefore(version: number) {
  const client = new MongoClient(MONGO_URL)
  const info = await client.db().admin().command({ buildInfo: 1 })
  await client.close()
  return info.versionArray[0] < version
}

class Address extends EmbeddedModel {
  @column.encrypted({ equality: true })
  declare street: string
}

function setup({ cleanup }: Pick<TestContext, 'cleanup'>, encryption: any = { localKey }) {
  const { mongo, queries } = createTestDatabase({ cleanup }, undefined, { encryption })

  /**
   * Reads the documents as the database sees them
   */
  const plain = new MongoClient(MONGO_URL)
  cleanup(() => plain.close())
  const raw = (name: string) => plain.db(mongo.connection().databaseName).collection(name)

  class Visit extends BaseModel {
    @column({ isPrimary: true })
    declare id: ObjectId

    @column.objectId()
    declare patientId: ObjectId

    @column.encrypted()
    declare reason: string
  }

  class Patient extends BaseModel {
    @column({ isPrimary: true })
    declare id: ObjectId

    @column()
    declare name: string

    @column.encrypted({ equality: true, serializeAs: null })
    declare ssn: string | null

    @column.encrypted()
    declare notes: any

    @column.encrypted({ equality: true, prepare: (value: string) => value?.toLowerCase() })
    declare email: string

    @embedsOne(() => Address)
    declare address: Address

    @hasMany(() => Visit)
    declare visits: any
  }

  Patient.useDatabase(mongo)
  Visit.useDatabase(mongo)
  return { Patient, Visit, mongo, queries, raw }
}

const isEncrypted = (value: any) => value instanceof Binary && value.sub_type === 6

test.group('Encryption | models', () => {
  test('store encrypted values and read them back', async ({ assert, cleanup }) => {
    const { Patient, raw, queries } = setup({ cleanup })
    const patient = await Patient.create({
      name: 'An',
      ssn: SECRET,
      notes: { allergies: ['nuts'], since: new Date(0) },
      email: 'An@Example.com',
      address: { street: SECRET } as any,
    })
    assert.equal(patient.ssn, SECRET)

    const document = (await raw('patients').findOne())!
    assert.equal(document.name, 'An')
    for (const value of [document.ssn, document.notes, document.email, document.address.street]) {
      assert.isTrue(isEncrypted(value))
    }
    assert.notInclude(Buffer.from(BSON.serialize(document)).toString('latin1'), SECRET)
    assert.notInclude(inspect(queries, { depth: null }), SECRET)
    assert.notInclude(JSON.stringify(queries), SECRET)

    const found = await Patient.findOrFail(patient.id)
    assert.equal(found.ssn, SECRET)
    assert.deepEqual(found.notes, { allergies: ['nuts'], since: new Date(0) })
    assert.equal(found.email, 'an@example.com', 'the output of "prepare" is encrypted')
    assert.equal(found.address.street, SECRET)
    assert.isFalse(found.$isDirty)
    assert.notProperty(found.serialize(), 'ssn')
  })

  test('update the values that changed', async ({ assert, cleanup }) => {
    const { Patient, raw, queries } = setup({ cleanup })
    const { id } = await Patient.create({ name: 'An', ssn: '1', notes: 'a' })
    const before = (await raw('patients').findOne())!

    const patient = await Patient.findOrFail(id)
    patient.name = 'Binh'
    await patient.save()
    assert.deepEqual(Object.keys(queries.at(-1)!.command.update.$set), ['name'])

    patient.ssn = SECRET
    patient.notes = null
    await patient.save()
    const after = (await raw('patients').findOne())!
    assert.isTrue(isEncrypted(after.ssn))
    assert.notDeepEqual(after.ssn, before.ssn)
    assert.isNull(after.notes)
    assert.equal((await patient.refresh()).ssn, SECRET)
  })

  test('query with equality', async ({ assert, cleanup }) => {
    const { Patient } = setup({ cleanup })
    await Patient.createMany([
      { name: 'A', ssn: '1', address: { street: 'x' } as any },
      { name: 'B', ssn: '2' },
      { name: 'C' },
    ])
    const names = async (query: any) => (await query.orderBy('name')).map((row: any) => row.name)

    assert.deepEqual(await names(Patient.query().where('ssn', '1')), ['A'])
    assert.deepEqual(await names(Patient.query().where({ ssn: '2', name: 'B' })), ['B'])
    assert.deepEqual(await names(Patient.query().whereIn('ssn', ['1', '2'])), ['A', 'B'])
    assert.deepEqual(await names(Patient.query().whereNot('ssn', '1')), ['B', 'C'])
    assert.deepEqual(await names(Patient.query().whereNull('ssn')), ['C'])
    assert.deepEqual(await names(Patient.query().where('address.street', 'x')), ['A'])
    assert.equal(await Patient.query().where('ssn', '1').count(), 1)
    assert.deepEqual(await Patient.query().where('ssn', '1').distinct('ssn'), ['1'])
    assert.equal((await Patient.query().where('ssn', '1').withCount('visits').first())!.name, 'A')
    assert.lengthOf(await Patient.pipeline().match((query) => query.where('ssn', '1')), 1)
    assert.equal((await Patient.firstOrCreate({ ssn: '1' }, { name: 'X' })).name, 'A')
  })

  test('write through the query builder', async ({ assert, cleanup }) => {
    const { Patient, raw } = setup({ cleanup })
    await Patient.createMany([
      { name: 'A', ssn: '1' },
      { name: 'B', ssn: '2' },
    ])
    await Patient.query().where('ssn', '1').update({ ssn: '3' })
    await Patient.query().where('ssn', '2').findOneAndUpdate({ ssn: '4' })
    await Patient.bulk((bulk) =>
      bulk.insert({ name: 'C', ssn: '5' }).updateOne({ ssn: '4' }, { ssn: '6' })
    )
    assert.sameMembers(await Patient.query().pluck('ssn'), ['3', '5', '6'])
    assert.isTrue((await raw('patients').find().toArray()).every(({ ssn }) => isEncrypted(ssn)))
    assert.equal((await Patient.query().where('ssn', '3').delete()).deletedCount, 1)
  })

  test('reject the conditions that can not work', async ({ assert, cleanup }) => {
    const { Patient } = setup({ cleanup })
    await assert.rejects(
      () => Patient.query().where('notes', 'a'),
      /can not be used in a condition/
    )
    await assert.rejects(() => Patient.query().where('ssn', '>', '1'), /only supports equality/)
    await assert.rejects(
      () => Patient.query().whereBetween('ssn', ['1', '2']),
      /only supports equality/
    )
    assert.throws(() => Patient.query().whereLike('ssn', '1%'), /only supports equality/)
  })

  test('work with relationships and transactions', async ({ assert, cleanup }) => {
    const { Patient } = setup({ cleanup })
    await Patient.transaction(async (trx) => {
      const patient = await Patient.create({ name: 'A', ssn: '1' }, { client: trx })
      await (patient as any).related('visits').create({ reason: SECRET })
    })
    const patient = await Patient.query()
      .where('ssn', '1')
      .preload('visits' as any)
      .firstOrFail()
    assert.equal(patient.visits[0].reason, SECRET)
  })
})

test.group('Encryption | safety', () => {
  test('never store the value when the connection has no encryption', async ({
    assert,
    cleanup,
  }) => {
    const { Patient, raw } = setup({ cleanup }, null)
    await assert.rejects(
      () => Patient.create({ name: 'An', ssn: SECRET }),
      /The value of "patients.ssn" must be encrypted/
    )
    await assert.rejects(() => Patient.createMany([{ ssn: SECRET }]), /must be encrypted/)
    await Patient.create({ name: 'An' })
    await assert.rejects(() => Patient.query().update({ ssn: SECRET }), /must be encrypted/)
    await assert.rejects(
      () => Patient.bulk((bulk) => bulk.insert({ ssn: SECRET })),
      /must be encrypted/
    )
    assert.equal(await raw('patients').countDocuments({ ssn: { $exists: true } }), 0)
  })

  test('reject an invalid key', ({ assert }) => {
    const connect = (encryption: any) => () =>
      new Connection('primary', { url: MONGO_URL, encryption }, createEmitter().emitter)

    assert.throws(connect({ localKey: 'abc' }), /must have 96 bytes/)
    assert.throws(connect({}), /needs a "localKey" or "kmsProviders"/)
    assert.throws(connect({ localKey, provider: 'aws' }), /needs a "localKey" or "kmsProviders"/)
  })

  test('fail to read with another master key', async ({ assert, cleanup }) => {
    const { Patient, mongo } = setup({ cleanup })
    await Patient.create({ ssn: SECRET })

    const other = createTestDatabase({ cleanup }, undefined, {
      encryption: {
        localKey: randomBytes(96).toString('base64'),
        keyVaultNamespace: `${mongo.connection().databaseName}.__keyVault`,
      },
    })
    const collection = other.mongo
      .connection()
      .client.db(mongo.connection().databaseName)
      .collection('patients')
    await assert.rejects(() => collection.findOne())
  })

  test('create a single key when many processes start together', async ({ assert, cleanup }) => {
    const { raw, mongo } = setup({ cleanup })
    const others = Array.from({ length: 4 }, () =>
      createTestDatabase({ cleanup }, undefined, {
        encryption: {
          localKey,
          keyVaultNamespace: `${mongo.connection().databaseName}.__keyVault`,
        },
      }).mongo.connection()
    )
    const ids = await Promise.all(others.map((connection) => connection.encryption!.keyId('k')))
    assert.equal(new Set(ids.map(String)).size, 1)
    assert.equal(await raw('__keyVault').countDocuments(), 1)
  })

  test('keep the keys when the database is cleared', async ({ assert, cleanup }) => {
    const { Patient, raw, mongo } = setup({ cleanup })
    await Patient.create({ ssn: SECRET })
    const client = mongo.connection().queryClient

    assert.deepEqual(await truncateDatabase(client), ['patients'])
    assert.isAbove(await raw('__keyVault').countDocuments(), 0)
    assert.deepEqual(await wipeDatabase(client), ['patients'])
    assert.isAbove(await raw('__keyVault').countDocuments(), 0)
  })

  test('keep working after the connection is closed', async ({ assert, cleanup }) => {
    const { Patient, mongo } = setup({ cleanup })
    await Patient.create({ ssn: '1' })
    await mongo.close()
    assert.equal((await Patient.query().where('ssn', '1').firstOrFail()).ssn, '1')
  })
})

test.group('Encryption | queryable', () => {
  test('create, query, update and delete', async ({ assert, cleanup }) => {
    const { mongo, raw } = setup({ cleanup })

    class Card extends BaseModel {
      @column({ isPrimary: true })
      declare id: ObjectId

      @column()
      declare label: string

      @column.encrypted({ queryable: true, equality: true, contention: 0 })
      declare number: string

      @column.encrypted({ queryable: true })
      declare holder: string
    }
    Card.useDatabase(mongo)

    const schema = new SchemaBuilder(mongo.connection().queryClient)
    await schema
      .createCollection('cards', (collection) => {
        collection.encrypted('number', { bsonType: 'string', equality: true, contention: 0 })
        collection.encrypted('holder', { bsonType: 'string' })
        collection.index('label')
      })
      .run()

    const card = await Card.create({ label: 'a', number: '42', holder: SECRET })
    await Card.createMany([
      { label: 'b', number: '42' },
      { label: 'c', number: '7' },
    ])

    const documents = await raw('cards').find().toArray()
    assert.isTrue(documents.every((document) => isEncrypted(document.number)))
    assert.notDeepEqual(documents[0].number, documents[1].number, 'equal values look different')

    const found = await Card.query().where('number', '42').orderBy('label')
    assert.deepEqual(
      found.map((item) => item.label),
      ['a', 'b']
    )
    assert.equal(found[0].holder, SECRET)
    assert.isEmpty(found[0].$extras)

    card.number = '99'
    await card.save()
    assert.equal(await Card.query().where('number', '42').count(), 1)
    assert.equal((await Card.query().where('number', '99').firstOrFail()).label, 'a')
    await card.delete()
    assert.equal(await Card.query().count(), 2)

    const client = mongo.connection().queryClient
    assert.deepEqual(await truncateDatabase(client), ['cards'])
    await schema.dropCollection('cards').run()
    const names = (await mongo.connection().db.listCollections().toArray()).map(({ name }) => name)
    assert.deepEqual(names, ['__keyVault'])
  }).skip(() => isBefore(7), 'Needs MongoDB 7')
})
