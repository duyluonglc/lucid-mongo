import { test } from '@japa/runner'
import { fileURLToPath } from 'node:url'
import { IgnitorFactory } from '@adonisjs/core/factories'
import Configure from '@adonisjs/core/commands/configure'

/**
 * One folder for each process, so many of them can run in parallel
 */
const BASE_URL = new URL(`./tmp/${process.pid}/`, import.meta.url)

test.group('Configure', (group) => {
  group.each.disableTimeout()
  group.each.setup(({ context }) => {
    context.fs.baseUrl = BASE_URL
    context.fs.basePath = fileURLToPath(BASE_URL)
  })

  test('create the config file and register the provider', async ({ fs, assert }) => {
    const app = new IgnitorFactory()
      .withCoreProviders()
      .withCoreConfig()
      .create(BASE_URL, {
        importer: (filePath) =>
          /^\.{1,2}\//.test(filePath) ? import(new URL(filePath, BASE_URL).href) : import(filePath),
      })
      .createApp('web')

    await app.init()
    await app.boot()

    await fs.create('.env', '')
    await fs.createJson('tsconfig.json', {})
    await fs.create('start/env.ts', `export default Env.create(new URL('./'), {})`)
    await fs.create('adonisrc.ts', `export default defineConfig({})`)

    const ace = await app.container.make('ace')
    ace.prompt.trap('Do you want to install the "mongodb" driver?').reject()

    const command = await ace.create(Configure, ['../../../index.ts'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileContains('config/mongodb.ts', `url: env.get('MONGODB_URL')`)
    await assert.fileContains('adonisrc.ts', 'lucid-mongo/mongodb_provider')
    await assert.fileContains('adonisrc.ts', 'lucid-mongo/commands')
    await assert.fileContains('.env', 'MONGODB_URL=mongodb://localhost:27017/')
    await assert.fileContains('start/env.ts', 'MONGODB_URL: Env.schema.string()')
  })
})
