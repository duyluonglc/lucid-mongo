import { test } from '@japa/runner'
import { Repl } from '@adonisjs/core/repl'

import { createApp } from './app.ts'
import { defineReplBindings } from '../../src/integrations/repl.ts'

test.group('Repl bindings', () => {
  test('load the database and the models', async ({ assert, cleanup, fs }) => {
    const { app, mongo } = await createApp({ cleanup })
    await fs.create('models/post.ts', 'export default class Post {}')
    app.modelsPath = () => `${fs.basePath}/models`

    const repl = new Repl()
    defineReplBindings(app, repl)

    const context: Record<string, any> = {}
    const instance: any = {
      server: { context },
      notify() {},
      colors: { dim: (value: string) => value, underline: (value: string) => value },
    }

    const methods = repl.getMethods()
    await methods.loadMongo.handler(instance)
    await methods.loadMongoModels.handler(instance)

    assert.strictEqual(context.mongo, mongo)
    assert.equal(context.mongoModels.post.name, 'Post')
  })
})
