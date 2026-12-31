'use strict'

/*
 * adonis-lucid
 *
 * (c) Harminder Virk <virk@adonisjs.com>
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
*/

const test = require('japa')
const fs = require('fs-extra')
const _ = require('lodash')
const path = require('path')
const Database = require('../../src/Database')
const Validator = require('../../src/Validator')
const helpers = require('./helpers')
const message = 'unique validation failed'

test.group('Validator | Unique', (group) => {
  group.before(async () => {
    await fs.ensureDir(path.join(__dirname, './tmp'))
    this.database = new Database(helpers.getConfig())
    await helpers.createCollections(this.database)
  })

  group.beforeEach(async () => {
    await this.database.collection('users').delete()
  })

  group.after(async () => {
    await helpers.dropCollections(this.database)
    this.database.close()
    try {
      await fs.remove(path.join(__dirname, './tmp'))
    } catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EBUSY') {
        throw error
      }
    }
  }).timeout(0)

  test('pass validation when row is found', async (assert) => {
    const validator = new Validator(this.database)
    const result = await validator.unique({ email: 'foo@bar.com' }, 'email', message, ['users'], _.get)
    assert.equal(result, 'validation passed')
  })

  test('skip validation when data does not have field', async (assert) => {
    const validator = new Validator(this.database)
    const result = await validator.unique({}, 'email', message, ['users'], _.get)
    assert.equal(result, 'validation skipped')
  })

  test('throw exception when there is a row', async (assert) => {
    assert.plan(1)
    const validator = new Validator(this.database)
    await this.database.collection('users').insert({ username: 'foo' })
    try {
      await validator.unique({ username: 'foo' }, 'username', message, ['users'], _.get)
    } catch (error) {
      assert.equal(error, 'unique validation failed')
    }
  })

  test('pass when whereNot key/value pairs are passed', async (assert) => {
    const validator = new Validator(this.database)
    await this.database.collection('users').insert({ id: 1, username: 'foo' })
    const args = ['users', 'username', 'id', 1]
    const result = await validator.unique({ username: 'foo' }, 'username', message, args, _.get)
    assert.equal(result, 'validation passed')
  })

  test('pass when the ignored _id is given as a string', async (assert) => {
    const validator = new Validator(this.database)
    const db = await this.database.connect()
    const { insertedId } = await db.collection('users').insertOne({ username: 'foo' })
    const args = ['users', 'username', '_id', String(insertedId)]
    const result = await validator.unique({ username: 'foo' }, 'username', message, args, _.get)
    assert.equal(result, 'validation passed')
  })

  test('support an ignored _id that is not an ObjectId', async (assert) => {
    const validator = new Validator(this.database)
    const db = await this.database.connect()

    for (const id of ['123456', 7]) {
      await db.collection('users').deleteMany({})
      await db.collection('users').insertOne({ _id: id, username: 'foo' })
      const args = ['users', 'username', '_id', id]
      const result = await validator.unique({ username: 'foo' }, 'username', message, args, _.get)
      assert.equal(result, 'validation passed')
    }
  })

  test('fail when another row has the value', async (assert) => {
    assert.plan(2)
    const validator = new Validator(this.database)
    const db = await this.database.connect()
    const { insertedId } = await db.collection('users').insertOne({ id: 1, username: 'foo' })
    await db.collection('users').insertOne({ id: 0, username: 'foo' })

    for (const ignored of [['id', 1], ['_id', String(insertedId)]]) {
      try {
        await validator.unique({ username: 'foo' }, 'username', message, ['users', 'username', ...ignored], _.get)
      } catch (error) {
        assert.equal(error, 'unique validation failed')
      }
    }
  })
})
