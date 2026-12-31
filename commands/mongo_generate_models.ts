import { args, flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'
import { stubsRoot } from '../stubs/main.ts'
import { Connection } from '../src/connection/index.ts'
import type { MongoDatabase } from '../src/database/main.ts'
import { migratorConfig } from '../src/migration/source.ts'
import { migrationCollections } from '../src/migration/runner.ts'
import { inspectCollection } from '../src/model_generator/inspector.ts'
import { ModelWriter, modelNameOf } from '../src/model_generator/writer.ts'

export default class MongoGenerateModels extends MongoCommand {
  static commandName = 'mongo:generate-models'
  static description = 'Generate the models of existing MongoDB collections from their documents'

  @args.spread({
    description: 'Names of the collections. Defaults to all of them',
    required: false,
  })
  declare collections?: string[]

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.number({
    description: 'Number of documents to read from each collection. Use 0 to read all of them',
    default: 10_000,
  })
  declare sample: number

  @flags.boolean({ description: 'Forcefully overwrite existing files' })
  declare force: boolean

  async run() {
    if (!Number.isInteger(this.sample) || this.sample < 0) {
      this.logger.error('"--sample" must be a positive number, or 0')
      this.exitCode = 1
      return
    }

    const db = await this.database()
    if (!db) {
      return
    }

    const connection = this.#createConnection(db)
    try {
      await this.#generate(connection, connection.name !== db.primaryConnectionName)
    } finally {
      await connection.close()
    }
  }

  /**
   * Dedicated connection that does not decrypt the values. Otherwise encrypted
   * fields would look like normal ones, and be saved without encryption by the
   * generated model.
   */
  #createConnection(db: MongoDatabase): Connection {
    const { name, config } = db.connection(this.connection || undefined)
    const { autoEncryption, ...options } = config.options ?? {}
    return new Connection(
      name,
      { ...config, options, encryption: undefined, debug: false },
      { emit() {} }
    )
  }

  async #generate(connection: Connection, isSecondary: boolean) {
    const collections = await this.#findCollections(connection)
    if (!collections) {
      return
    }

    const codemods = await this.createCodemods()
    codemods.overwriteExisting = this.force === true
    const generated = new Map<string, string>()

    for (const collection of collections) {
      const name = modelNameOf(collection)
      const fileName = this.app.generators.modelFileName(name)

      const previous = generated.get(fileName)
      if (previous) {
        this.logger.warning(
          `"${collection}" is skipped, its model has the same name as the one of "${previous}"`
        )
        continue
      }

      const { stats, total } = await inspectCollection(
        connection.collection(collection),
        this.sample
      )
      if (stats.count === 0) {
        this.logger.warning(`"${collection}" is skipped, it has no documents`)
        continue
      }
      generated.set(fileName, collection)

      const writer = new ModelWriter(name, {
        collection,
        stats,
        connection: isSecondary ? connection.name : undefined,
      })
      const contents = writer.write()
      await codemods.makeUsingStub(stubsRoot, 'make/model/generated.stub', {
        modelFileName: fileName,
        contents: contents.trimEnd(),
      })

      for (const warning of writer.warnings) {
        this.logger.warning(warning)
      }
      if (this.sample && total > this.sample) {
        this.logger.warning(
          `Read ${stats.count} of the ${total} documents of "${collection}". Rare fields may be missing, use "--sample=0" to read all of them`
        )
      }
    }
  }

  /**
   * Returns the requested collections, or the ones of the application
   */
  async #findCollections(connection: Connection): Promise<string[] | undefined> {
    const existing = await connection.db.listCollections().toArray()

    if (this.collections?.length) {
      const missing = this.collections.filter(
        (name) => !existing.some((item) => item.name === name)
      )
      if (missing.length) {
        this.logger.error(`Unknown collection(s): ${missing.join(', ')}`)
        this.exitCode = 1
        return
      }
      return [...new Set(this.collections)]
    }

    const internal = Object.values(migrationCollections(migratorConfig(connection.config)))
    return existing
      .filter(({ type }) => type !== 'view')
      .map(({ name }) => name)
      .filter((name) => !/^(system|enxcol_)\.|\.(files|chunks)$/.test(name))
      .filter((name) => !internal.includes(name))
      .sort()
  }
}
