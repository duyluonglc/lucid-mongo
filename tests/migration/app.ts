import { ObjectId } from 'mongodb'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { TestContext } from '@japa/runner/core'

import { MONGO_URL } from '../helpers.ts'

const sourceUrl = (path: string) => new URL(`../../src/${path}`, import.meta.url).href

export const SCHEMA_URL = sourceUrl('schema/main.ts')
export const SEEDERS_URL = sourceUrl('seeders/main.ts')

/**
 * An application with its own folder and databases. The modules of a migration
 * are cached by path, so the folder is never reused
 */
export async function createApp(
  { fs, cleanup }: Pick<TestContext, 'fs' | 'cleanup'>,
  { connection = {}, env }: { connection?: object; env?: string } = {}
) {
  const folder = new ObjectId().toHexString()
  const root = new URL(`${folder}/`, fs.baseUrl)
  const database = `lucid_mongo_${folder}`

  const previousEnv = process.env.NODE_ENV
  if (env) {
    process.env.NODE_ENV = env
  }

  const app = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: {
        providers: [() => import('../../providers/mongodb_provider.ts')],
      },
      config: {
        mongodb: {
          connection: 'primary',
          connections: {
            primary: { url: MONGO_URL, database, debug: true, ...connection },
            secondary: { url: MONGO_URL, database: `${database}_secondary` },
          },
        },
      },
    })
    .create(root)
    .createApp('console')

  await app.init()
  await app.boot()

  if (env) {
    process.env.NODE_ENV = previousEnv
  }

  const mongo = await app.container.make('mongo.db')

  cleanup(async () => {
    await mongo.connection('primary').db.dropDatabase()
    await mongo.connection('secondary').db.dropDatabase()
    await app.terminate()
  })

  const create = (path: string, contents: string) => fs.create(`${folder}/${path}`, contents)

  /**
   * A migration that creates a collection
   */
  const migration = (name: string, collection: string, body?: { up: string; down: string }) => {
    const { up, down } = body ?? {
      up: `this.schema.createCollection('${collection}')`,
      down: `this.schema.dropCollection('${collection}')`,
    }

    return create(
      `database/mongo_migrations/${name}.ts`,
      `import { BaseSchema } from '${SCHEMA_URL}'
      export default class extends BaseSchema {
        async up() { ${up} }
        async down() { ${down} }
      }`
    )
  }

  const seeder = (path: string, run: string, environment?: string[]) =>
    create(
      `database/mongo_seeders/${path}.ts`,
      `import { BaseSeeder } from '${SEEDERS_URL}'
      export default class extends BaseSeeder {
        ${environment ? `static environment = ${JSON.stringify(environment)}` : ''}
        async run() { ${run} }
      }`
    )

  const collections = async () => {
    const list = await mongo.connection().db.listCollections().toArray()
    return list
      .map(({ name }) => name)
      .filter((name) => !name.startsWith('system.'))
      .sort()
  }

  return { app, mongo, folder, create, migration, seeder, collections }
}
