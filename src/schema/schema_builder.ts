import { isDeepStrictEqual } from 'node:util'
import type { CollationOptions, Document, IndexDescriptionInfo } from 'mongodb'

import * as errors from '../errors.ts'
import type { PipelineBuilder } from '../mql/pipeline_builder.ts'
import type { QueryClient } from '../client/query_client.ts'
import { CollectionBuilder, toIndexSpec } from './collection_builder.ts'
import type { IndexFields } from '../types/migration.ts'

type CollectionCallback = (collection: CollectionBuilder) => void

/**
 * Runs the administration commands through the client, so they are reported and
 * use its session
 */
export class SchemaCommands {
  constructor(readonly client: QueryClient) {}

  get #session() {
    return this.client.session && { session: this.client.session }
  }

  #run<Result>(
    collection: string,
    operation: string,
    command: Document,
    callback: () => Promise<Result>
  ) {
    return this.client.execute({ collection, operation, command }, callback)
  }

  command(collection: string, command: Document) {
    return this.#run(collection, 'command', command, () =>
      this.client.db.command(command, { ...this.#session })
    )
  }

  /**
   * Collections and views of the database, or the one with the given name
   */
  async listCollections(name?: string): Promise<Document[]> {
    const filter = name === undefined ? {} : { name }
    return this.#run(name ?? '', 'listCollections', { filter }, () =>
      this.client.db.listCollections(filter, { ...this.#session }).toArray()
    )
  }

  async hasCollection(name: string): Promise<boolean> {
    const collections = await this.listCollections(name)
    return collections.length > 0
  }

  async listIndexes(collection: string): Promise<IndexDescriptionInfo[]> {
    if (!(await this.hasCollection(collection))) {
      return []
    }

    return this.#run(collection, 'listIndexes', {}, () =>
      this.client
        .collection(collection)
        .listIndexes({ ...this.#session })
        .toArray()
    )
  }

  createCollection(name: string, options: Document) {
    return this.#run(name, 'createCollection', { options }, () =>
      this.client.db.createCollection(name, { ...options, ...this.#session })
    )
  }

  async dropCollection(name: string) {
    /**
     * Queryable Encryption uses other collections, dropped along with this one
     */
    const [info] = this.client.connection.encryption ? await this.listCollections(name) : []
    const encryptedFields = info?.options?.encryptedFields

    return this.#run(name, 'dropCollection', {}, () =>
      this.client.db.dropCollection(name, {
        ...(encryptedFields && { encryptedFields }),
        ...this.#session,
      })
    )
  }

  renameCollection(from: string, to: string) {
    return this.#run(from, 'renameCollection', { to }, () =>
      this.client.db.renameCollection(from, to, { ...this.#session })
    )
  }

  createIndex(collection: string, spec: Document, options: Document) {
    return this.#run(collection, 'createIndex', { spec, options }, () =>
      this.client.collection(collection).createIndex(spec as any, { ...options, ...this.#session })
    )
  }

  async dropIndex(collection: string, nameOrFields: IndexFields) {
    const name = await this.#indexName(collection, nameOrFields)
    return this.#run(collection, 'dropIndex', { name }, () =>
      this.client.collection(collection).dropIndex(name, { ...this.#session })
    )
  }

  async #indexName(collection: string, nameOrFields: IndexFields): Promise<string> {
    const indexes = await this.listIndexes(collection)
    if (typeof nameOrFields === 'string' && indexes.some(({ name }) => name === nameOrFields)) {
      return nameOrFields
    }

    const entries = Object.entries(toIndexSpec(nameOrFields))
    const defaultName = entries.flat().join('_')
    const index = indexes.find(
      ({ name, key }) => name === defaultName || isDeepStrictEqual(Object.entries(key), entries)
    )

    return index?.name ?? (typeof nameOrFields === 'string' ? nameOrFields : defaultName)
  }

  createSearchIndex(collection: string, description: Document) {
    return this.#run(collection, 'createSearchIndex', description, () =>
      this.client.collection(collection).createSearchIndex(description as any)
    )
  }

  updateSearchIndex(collection: string, name: string, definition: Document) {
    return this.#run(collection, 'updateSearchIndex', { name, definition }, () =>
      this.client.collection(collection).updateSearchIndex(name, definition)
    )
  }

  async isSharded(): Promise<boolean> {
    const { msg } = await this.command('', { hello: 1 })
    return msg === 'isdbgrid'
  }

  adminCommand(collection: string, command: Document) {
    return this.#run(collection, 'command', command, () => this.client.db.admin().command(command))
  }

  dropSearchIndex(collection: string, name: string) {
    return this.#run(collection, 'dropSearchIndex', { name }, () =>
      this.client.collection(collection).dropSearchIndex(name)
    )
  }

  updateMany(collection: string, filter: Document, update: Document, options: Document = {}) {
    return this.#run(collection, 'updateMany', { filter, update, options }, () =>
      this.client
        .collection(collection)
        .updateMany(filter, update, { ...options, ...this.#session })
    )
  }

  deleteMany(collection: string) {
    return this.#run(collection, 'deleteMany', { filter: {} }, () =>
      this.client.collection(collection).deleteMany({}, { ...this.#session })
    )
  }
}

/**
 * Queues the changes of a migration, and runs them in order
 */
export class SchemaBuilder {
  #commands: SchemaCommands
  #queue: (() => Promise<unknown>)[] = []

  constructor(client: QueryClient) {
    this.#commands = new SchemaCommands(client)
  }

  defer(callback: () => Promise<unknown>): this {
    this.#queue.push(callback)
    return this
  }

  /**
   * Runs the queued changes. The remaining ones are dropped when one fails
   */
  async run(): Promise<void> {
    const queue = this.#queue
    this.#queue = []

    for (const operation of queue) {
      await operation()
    }
  }

  createCollection(name: string, callback?: CollectionCallback): this {
    const collection = new CollectionBuilder(name)
    callback?.(collection)
    return this.defer(() => this.#create(collection))
  }

  createCollectionIfNotExists(name: string, callback?: CollectionCallback): this {
    const collection = new CollectionBuilder(name)
    callback?.(collection)

    return this.defer(async () => {
      if (!(await this.#commands.hasCollection(name))) {
        await this.#create(collection)
      }
    })
  }

  alterCollection(name: string, callback: CollectionCallback): this {
    const collection = new CollectionBuilder(name, true)
    callback(collection)
    return this.defer(() => this.#alter(collection))
  }

  dropCollection(name: string): this {
    return this.defer(async () => {
      /**
       * Recent servers ignore a missing collection, older ones fail
       */
      if (!(await this.#commands.hasCollection(name))) {
        throw new errors.E_INVALID_MONGO_QUERY([`The collection "${name}" does not exist`])
      }
      await this.#commands.dropCollection(name)
    })
  }

  dropCollectionIfExists(name: string): this {
    return this.defer(async () => {
      if (await this.#commands.hasCollection(name)) {
        await this.#commands.dropCollection(name)
      }
    })
  }

  /**
   * Creates a read only collection, computed from another one
   */
  createView(
    name: string,
    source: string,
    pipeline: Document[] | ((pipeline: PipelineBuilder) => void),
    options: { collation?: CollationOptions } = {}
  ): this {
    return this.defer(async () => {
      let stages = pipeline
      if (typeof stages === 'function') {
        const builder = this.#commands.client.pipeline(source)
        stages(builder)
        stages = builder.toPipeline()
      }

      await this.#commands.createCollection(name, { ...options, viewOn: source, pipeline: stages })
    })
  }

  dropView(name: string): this {
    return this.dropCollection(name)
  }

  /**
   * Distributes the documents of a collection among the shards. The names are the
   * ones of the database. It does nothing when the server is not a sharded
   * cluster, so the same migration can run in development.
   */
  shardCollection(
    name: string,
    key: string | string[] | Record<string, 1 | 'hashed'>,
    options: { unique?: boolean; numInitialChunks?: number; collation?: CollationOptions } = {}
  ): this {
    return this.defer(async () => {
      if (!(await this.#commands.isSharded())) {
        return
      }

      const { databaseName } = this.#commands.client.connection
      const [major] = await this.#commands.client.connection.serverVersion()
      if (major < 6) {
        await this.#commands.adminCommand(name, { enableSharding: databaseName })
      }

      await this.#commands.adminCommand(name, {
        shardCollection: `${databaseName}.${name}`,
        key: toIndexSpec(key),
        ...options,
      })
    })
  }

  renameCollection(from: string, to: string): this {
    return this.defer(() => this.#commands.renameCollection(from, to))
  }

  /**
   * Runs a command of the database
   */
  raw(command: Document): this {
    return this.defer(() => this.#commands.command(Object.keys(command)[0] ?? '', command))
  }

  /**
   * Reads the database right away, before the queued changes are made
   */
  hasCollection(name: string): Promise<boolean> {
    return this.#commands.hasCollection(name)
  }

  /**
   * Accepts the name of the index, or the fields it was created with
   */
  async hasIndex(collection: string, index: IndexFields): Promise<boolean> {
    const indexes = await this.#commands.listIndexes(collection)
    const entries = Object.entries(toIndexSpec(index))

    return indexes.some(
      ({ name, key }) => name === index || isDeepStrictEqual(Object.entries(key), entries)
    )
  }

  async #create(collection: CollectionBuilder) {
    const { level, action } = collection.validationOptions

    await this.#commands.createCollection(collection.name, {
      ...collection.collectionOptions,
      ...(await this.#encryptedFields(collection)),
      ...(collection.hasSchemaChanges && {
        validator: { $jsonSchema: collection.compileSchema() },
      }),
      ...(level && { validationLevel: level }),
      ...(action && { validationAction: action }),
    })

    await this.#changeData(collection, false)
    await this.#createIndexes(collection)
  }

  async #encryptedFields({ name, encryptedFields }: CollectionBuilder) {
    if (!encryptedFields.length) {
      return {}
    }

    const { encryption } = this.#commands.client.connection
    if (!encryption) {
      throw new errors.E_ENCRYPTION_REQUIRED([`${name}.${encryptedFields[0].path}`])
    }

    const fields: Document[] = []
    for (const { path, bsonType, equality, contention = 8, keyName } of encryptedFields) {
      fields.push({
        path,
        bsonType,
        keyId: await encryption.keyId(keyName ?? `${name}.${path}`),
        ...(equality && { queries: { queryType: 'equality', contention } }),
      })
    }
    return { encryptedFields: { fields } }
  }

  /**
   * The order matters: an index may be in the way of the data changes, and the
   * new validator and indexes expect the changed data
   */
  async #alter(collection: CollectionBuilder) {
    const { name } = collection

    for (const index of collection.droppedIndexes) {
      await this.#commands.dropIndex(name, index)
    }
    for (const index of collection.droppedSearchIndexes) {
      await this.#commands.dropSearchIndex(name, index)
    }
    for (const { name: index, definition } of collection.updatedSearchIndexes) {
      await this.#commands.updateSearchIndex(name, index, definition)
    }
    for (const index of collection.hiddenIndexes) {
      await this.#commands.command(name, { collMod: name, index })
    }

    let validator: Document | undefined
    if (collection.dataChanges.length || collection.hasSchemaChanges) {
      const [info] = await this.#commands.listCollections(name)
      validator = info?.options?.validator
    }

    await this.#changeData(collection, !!validator)

    const { level, action } = collection.validationOptions
    const changes: Document = {
      ...collection.collectionOptions,
      ...(collection.hasSchemaChanges && {
        validator: {
          ...validator,
          $jsonSchema: collection.compileSchema(validator?.$jsonSchema),
        },
      }),
      ...(level && { validationLevel: level }),
      ...(action && { validationAction: action }),
    }
    if (Object.keys(changes).length) {
      await this.#commands.command(name, { collMod: name, ...changes })
    }

    await this.#createIndexes(collection)
  }

  /**
   * The current validator describes the documents before the change, so it can
   * not be applied to the changed ones
   */
  async #changeData({ name, dataChanges }: CollectionBuilder, hasValidator: boolean) {
    for (const { filter, update } of dataChanges) {
      await this.#commands.updateMany(name, filter, update, {
        ...(hasValidator && { bypassDocumentValidation: true }),
      })
    }
  }

  async #createIndexes({ name, indexDefinitions, searchIndexes }: CollectionBuilder) {
    for (const { spec, options } of indexDefinitions) {
      const { partial, ...rest } = options
      await this.#commands.createIndex(name, spec, {
        ...rest,
        ...(partial && { partialFilterExpression: partial }),
      })
    }
    for (const description of searchIndexes) {
      await this.#commands.createSearchIndex(name, description)
    }
  }
}
