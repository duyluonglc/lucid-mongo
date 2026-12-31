import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import { ListLoader } from '@adonisjs/core/ace'
import {
  Binary,
  Decimal128,
  Long,
  MaxKey,
  ObjectId,
  UUID,
  type Collection,
  type Document,
} from 'mongodb'

import { createApp } from '../migration/app.ts'
import { BaseModel, column } from '../../src/orm/main.ts'
import { modelNameOf } from '../../src/model_generator/writer.ts'
import MongoGenerateModels from '../../commands/mongo_generate_models.ts'

const ORM_URL = new URL('../../src/orm/main.ts', import.meta.url).href

async function setup(context: any, options?: Parameters<typeof createApp>[1]) {
  const app = await createApp(context, options)
  const ace = await app.app.container.make('ace')
  ace.addLoader(new ListLoader([MongoGenerateModels]))
  await ace.boot()
  ace.ui.switchMode('raw')

  const path = (name: string) => new URL(`${app.folder}/app/models/${name}.ts`, context.fs.baseUrl)

  return {
    ...app,
    generate: (args: string[] = []) => ace.exec('mongo:generate-models', args),
    logs: () =>
      ace.ui.logger
        .getLogs()
        .map(({ message }) => message)
        .join('\n'),
    read: (name: string) => readFile(path(name), 'utf-8'),

    /**
     * Imports the generated model, with the source code of the package
     */
    async load(name: string) {
      const contents = await readFile(path(name), 'utf-8')
      await writeFile(path(name), contents.replace('lucid-mongo/orm', ORM_URL))
      const { default: Model } = await import(path(name).href)
      return Model
    },
  }
}

/**
 * The documents must be read completely, and must not change when saved
 */
async function assertComplete(assert: any, Model: any, collection: Collection<Document>) {
  const before = await collection.find().sort({ _id: 1 }).toArray()
  const models = await Model.all()
  assert.lengthOf(models, before.length)

  for (const model of models) {
    assert.deepEqual(model.$extras, {})
    assert.deepEqual(model.$dirty, {})
    await model.save()
  }
  assert.deepEqual(await collection.find().sort({ _id: 1 }).toArray(), before)
}

test.group('Generate models', (group) => {
  group.each.timeout(20_000)

  test('find the types of the fields', async (context) => {
    const { assert } = context
    const app = await setup(context)
    const users = app.mongo.collection('users')
    const embedded = () => ({ _id: new ObjectId(), city: 'Hanoi', updated_at: new Date() })
    await users.insertMany([
      {
        email: 'a@b.c',
        password: 'secret',
        fullName: `It's "me"`,
        created_at: new Date(),
        updated_at: new Date(),
        born: new Date(),
        company_id: new ObjectId(),
        role_ids: [new ObjectId()],
        age: 20,
        score: 1.5,
        is_admin: true,
        balance: Decimal128.fromString('1.10'),
        big: Long.fromString('9223372036854775807'),
        uuid: new UUID(),
        file: new Binary(Buffer.from('a')),
        vector: Binary.fromFloat32Array(Float32Array.from([1, 2])),
        location: { type: 'Point', coordinates: [1, 2] },
        tags: ['a'],
        settings: { 'theme': 'dark', 'first-name': 'a', 'nested': { count: 1 } },
        by_user: { [new ObjectId().toHexString()]: 1 },
        lines: [{ sku: 'a', quantity: 1 }, { sku: 'b' }],
        address: embedded(),
        phones: [embedded(), embedded()],
        nothing: null,
      },
      { email: null, company_id: new ObjectId().toHexString(), born: 'unknown', big: 1 },
    ])

    const command = await app.generate()
    assert.equal(command.exitCode, 0)

    const contents = await app.read('user')
    const includes = (...lines: string[]) =>
      assert.include(contents, lines.map((line) => `  ${line}`).join('\n'))

    includes('@column({ isPrimary: true })', 'declare id: ObjectId\n')
    includes('@column()', 'declare email: string | null\n')
    includes('@column({ serializeAs: null })', 'declare password?: string\n')
    includes(`@column({ columnName: 'fullName' })`, 'declare fullName?: string\n')
    includes('@column.objectId()', 'declare companyId: ObjectId\n')
    includes('@column.objectId()', 'declare roleIds?: ObjectId[]\n')
    includes('@column()', 'declare age?: number\n')
    includes('@column()', 'declare score?: number\n')
    includes('@column()', 'declare isAdmin?: boolean\n')
    includes('@column.decimal()', 'declare balance?: string\n')
    includes('@column.bigint()', 'declare big: bigint\n')
    includes('@column.uuid()', 'declare uuid?: UUID\n')
    includes('@column.binary()', 'declare file?: Buffer\n')
    includes('@column.vector()', 'declare vector?: number[]\n')
    includes('@column.geoPoint()', 'declare location?: { longitude: number; latitude: number }\n')
    includes('@column()', 'declare tags?: string[]\n')
    includes('@column()', 'declare byUser?: Record<string, unknown>\n')
    includes(
      'declare settings?: {',
      '  theme: string',
      `  'first-name': string`,
      '  nested: {',
      '    count: number'
    )
    includes('declare lines?: Array<{', '  sku: string', '  quantity?: number', '}>')
    includes('@embedsOne(() => UserAddress)', 'declare address?: UserAddress\n')
    includes('@embedsMany(() => UserPhone)', 'declare phones?: UserPhone[]\n')
    includes('// Only null values were found', '@column()', 'declare nothing?: unknown\n')
    includes('declare born: Date | string\n')
    includes('@column.dateTime({ autoCreate: true })', 'declare createdAt?: DateTime\n')
    includes('@column.dateTime({ autoCreate: true, autoUpdate: true })')
    assert.include(contents, 'export class UserAddress extends EmbeddedModel {')
    assert.notInclude(contents, 'static')
    assert.include(app.logs(), 'User.born: Different types were found: date (1), string (1)')

    await assertComplete(assert, await app.load('user'), users)
  })

  test('support unusual names', async (context) => {
    const { assert } = context
    const app = await setup(context)
    const collection = app.mongo.collection('2fa-codes')
    await collection.insertOne({
      'id': 1,
      '__v': 0,
      'v': 1,
      'save': true,
      '2fa': 'a',
      'a b': 1,
      'address1': 'a',
      'address_1': 'b',
      "it's": 1,
      'tên': 'a',
    })

    await app.generate(['2fa-codes'])
    const name = modelNameOf('2fa-codes')
    assert.match(name, /^Model2/)

    const { generators } = await import('@adonisjs/core/app')
    const file = generators.modelFileName(name).replace('.ts', '')
    const contents = await app.read(file)
    assert.include(contents, `static collection = '2fa-codes'`)
    assert.include(contents, `columnName: 'save' })\n  declare saveField: boolean`)
    assert.include(contents, `columnName: 'id' })\n  declare idField: number`)

    await assertComplete(assert, await app.load(file), collection)
  })

  test('support other primary keys', async (context) => {
    const { assert } = context
    const app = await setup(context)
    const countries = app.mongo.collection<any>('countries')
    await countries.insertMany([{ _id: 'vn' }, { _id: 'fr' }])
    const devices = app.mongo.collection<any>('devices')
    await devices.insertOne({ _id: new UUID() })

    await app.generate()
    assert.include(await app.read('country'), 'static selfAssignPrimaryKey = true')
    assert.include(await app.read('country'), 'declare id: string')
    assert.include(await app.read('device'), '@column.uuid({ isPrimary: true })')

    await assertComplete(assert, await app.load('country'), countries)
    await assertComplete(assert, await app.load('device'), devices)
  })

  test('skip what is not a model', async (context) => {
    const { assert, fs } = context
    const app = await setup(context)
    const { db } = app.mongo.connection()
    for (const name of ['users', 'user', 'adonis_schema', 'fs.files', 'fs.chunks']) {
      await db.collection(name).insertOne({ value: new MaxKey() })
    }
    await db.createCollection('empty')
    await db.createCollection('adults', { viewOn: 'users', pipeline: [] })

    assert.equal((await app.generate()).exitCode, 0)
    const { readdir } = await import('node:fs/promises')
    assert.deepEqual(await readdir(new URL(`${app.folder}/app/models`, fs.baseUrl)), ['user.ts'])
    assert.include(app.logs(), '"empty" is skipped')
    assert.include(app.logs(), '"users" is skipped')

    // Views can be requested
    await app.generate(['adults'])
    assert.include(await app.read('adult'), 'declare value: unknown')
  })

  test('keep the existing files, unless forced', async (context) => {
    const { assert } = context
    const app = await setup(context)
    await app.mongo.collection('users').insertOne({ email: 'a' })
    await app.create('app/models/user.ts', 'mine')

    await app.generate()
    assert.equal(await app.read('user'), 'mine')
    await app.generate(['--force'])
    assert.include(await app.read('user'), 'declare email: string')
  })

  test('read a sample', async (context) => {
    const { assert } = context
    const app = await setup(context)
    const users = app.mongo.collection('users')
    await users.insertMany(Array.from({ length: 20 }, (_, index) => ({ [`field${index}`]: 1 })))

    await app.generate(['users', '--sample=5'])
    assert.include(app.logs(), 'Read 5 of the 20 documents of "users"')
    await app.generate(['users', '--sample=0', '--force'])
    assert.lengthOf((await app.read('user')).match(/declare field/g)!, 20)
  })

  test('use another connection', async (context) => {
    const { assert } = context
    const app = await setup(context)
    await app.mongo.connection('secondary').collection('events').insertOne({ name: 'a' })

    await app.generate(['--connection=secondary'])
    assert.include(await app.read('event'), `static connection = 'secondary'`)
  })

  test('never read encrypted fields as normal ones', async (context) => {
    const { assert } = context
    const localKey = randomBytes(96).toString('base64')
    const app = await setup(context, { connection: { encryption: { localKey } } })

    class Patient extends BaseModel {
      @column({ isPrimary: true })
      declare id: ObjectId

      @column.encrypted({ equality: true })
      declare ssn: string

      @column.encrypted()
      declare notes: string
    }
    await Patient.create({ ssn: '012', notes: 'a' })

    await app.generate(['patients'])
    const contents = await app.read('patient')
    assert.include(contents, '@column.encrypted({ equality: true })\n  declare ssn: unknown')
    assert.include(contents, '@column.encrypted()\n  declare notes: unknown')
    assert.include(app.logs(), 'Patient.ssn: Encrypted value')

    const Model = await app.load('patient')
    assert.equal((await Model.firstOrFail()).ssn, '012')
  })

  test('reject wrong options', async (context) => {
    const { assert } = context
    const app = await setup(context)
    assert.equal((await app.generate(['missing'])).exitCode, 1)
    assert.equal((await app.generate(['--sample=-1'])).exitCode, 1)
    assert.equal((await app.generate(['--connection=nope'])).exitCode, 1)
    assert.include(app.logs(), 'Unknown collection(s): missing')
  })
})
