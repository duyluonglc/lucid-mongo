import { test } from '@japa/runner'

import { createApp } from '../migration/app.ts'
import { SeedersRunner } from '../../src/seeders/main.ts'

const record = (name: string) => `await this.client.from('seeds').insert({ name: '${name}' })`

test.group('Seeders', () => {
  test('list the main seeders first', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.seeder('a_users', record('a'))
    await app.seeder('main/z_first', record('z'))
    await app.seeder('index_seeder', record('index'))
    await app.seeder('b_maintenance', record('b'))

    const list = await new SeedersRunner(app.mongo, app.app).getList()
    assert.deepEqual(
      list.map(({ name }) => name.replace('database/mongo_seeders/', '')),
      ['index_seeder', 'main/z_first', 'a_users', 'b_maintenance']
    )
  })

  test('run a seeder on the connection', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.seeder('a', record('a'))

    const runner = new SeedersRunner(app.mongo, app.app, 'secondary')
    const [file] = await runner.getList()
    const result = await runner.run(file)

    assert.equal(result.status, 'completed')
    assert.equal(await app.mongo.connection('secondary').from('seeds').count(), 1)
    assert.equal(await app.mongo.from('seeds').count(), 0)
  })

  test('ignore the seeders of other environments and report failures', async (context) => {
    const { assert } = context
    const app = await createApp(context)
    await app.seeder('a', record('a'), ['production'])
    await app.seeder('b', `throw new Error('boom')`)
    await app.create('database/mongo_seeders/c.ts', 'export default class {}')

    const runner = new SeedersRunner(app.mongo, app.app)
    const [ignored, failed, invalid] = await Promise.all(
      (await runner.getList()).map((file) => runner.run(file))
    )

    assert.equal(ignored.status, 'ignored')
    assert.equal(failed.status, 'failed')
    assert.equal(failed.error.message, 'boom')
    assert.match(invalid.error.message, /Invalid seeder class/)
    assert.equal(await app.mongo.from('seeds').count(), 0)
  })

  test('use the paths of the config', async (context) => {
    const { assert } = context
    const app = await createApp(context, {
      connection: { seeders: { paths: ['./seeds/'] } },
    })
    await app.create('seeds/one.ts', 'export default class {}')

    const list = await new SeedersRunner(app.mongo, app.app).getList()
    assert.deepEqual(
      list.map(({ name }) => name),
      ['seeds/one']
    )
  })
})
