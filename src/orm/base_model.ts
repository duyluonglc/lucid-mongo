/*
 * Follows the design of the base model from @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import Hooks from '@poppinss/hooks'
import type { BulkWriteResult, Collection, Document, TransactionOptions } from 'mongodb'
import { defineStaticProperty } from '@poppinss/utils'

import * as errors from '../errors.ts'
import { diffValues } from './values.ts'
import { keyOf } from './relations/relation.ts'
import { ModelCore } from './model_core.ts'
import { Preloader } from './preloader.ts'
import { ModelChangeStream, type WatchOptions } from '../change_stream/main.ts'
import type { MongoDatabase } from '../database/main.ts'
import type { BulkBuilder, BulkOptions } from '../query/bulk_builder.ts'
import type { QueryClient } from '../client/query_client.ts'
import { TransactionClient } from '../client/transaction_client.ts'
import { PipelineBuilder } from '../mql/pipeline_builder.ts'
import type { RelationCallback } from './relations/relation.ts'
import type { RelatedQuery, RelationClient } from '../types/relations.ts'
import { ModelQueryBuilder, type QueryScope } from './model_query_builder.ts'
import type {
  ModelAssignOptions,
  ModelAttributes,
  ModelClass,
  ModelEvent,
  ModelOptions,
  RelationNames,
} from '../types/model.ts'

type Attributes<Model extends ModelClass> = Partial<ModelAttributes<InstanceType<Model>>>

/**
 * Base class of the models stored in a collection
 */
export class BaseModel extends ModelCore {
  /**
   * Set by the service provider
   */
  static $database?: MongoDatabase

  /**
   * Name of the collection. Computed from the name of the model by default
   */
  static collection: string

  /**
   * Connection to use, when it is not the default one
   */
  static connection?: string

  /**
   * Attributes of the shard key, when the collection is sharded. They are added
   * to the filter of the operations made by the instances, so the server knows
   * which shard has the document.
   */
  static shardKey?: string | string[]

  /**
   * Set it to true when the primary key is assigned by the application, and is
   * not an ObjectId
   */
  static selfAssignPrimaryKey: boolean

  /**
   * Value that identifies the model in the polymorphic relationships. Defaults
   * to the name of the collection
   */
  static morphType?: string

  /**
   * Type of the resource in a JSON:API document. Defaults to the name of the
   * collection
   */
  static jsonApiType?: string
  static $hooks: Hooks<any>

  static override boot() {
    if (Object.hasOwn(this, 'booted') && this.booted) {
      return
    }

    super.boot()
    defineStaticProperty(this, 'collection', {
      initialValue: this.namingStrategy.collectionName(this),
      strategy: 'define',
    })
    defineStaticProperty(this, 'selfAssignPrimaryKey', { initialValue: false, strategy: 'inherit' })
    defineStaticProperty(this, '$hooks', {
      initialValue: new Hooks(),
      strategy: (value) => {
        const hooks = new Hooks<any>()
        hooks.merge(value)
        return hooks
      },
    })
  }

  static get $morphType(): string {
    return this.morphType ?? this.collection
  }

  static useDatabase(database: MongoDatabase) {
    this.$database = database
  }

  /**
   * Client that executes the queries of the model
   */
  static $client(options: ModelOptions = {}): QueryClient {
    if (options.client) {
      return options.client
    }
    if (!this.$database) {
      throw new errors.E_INVALID_MODEL([
        `"${this.name}" can not run queries before the application is booted`,
      ])
    }

    return this.$database.connection(options.connection ?? this.connection).queryClient
  }

  /**
   * The collection of the official driver
   */
  static $collection<Schema extends Document = Document>(
    options?: ModelOptions
  ): Collection<Schema> {
    this.boot()
    return this.$client(options).collection<Schema>(this.collection)
  }

  /**
   * Listens to the changes made to the documents
   */
  static watch<Model extends ModelClass>(
    this: Model,
    options?: WatchOptions
  ): ModelChangeStream<Model> {
    this.boot()
    return new ModelChangeStream(this, options)
  }

  static query<Model extends ModelClass>(
    this: Model,
    options?: ModelOptions
  ): ModelQueryBuilder<Model> {
    this.boot()
    if (!this.$columns.get(this.primaryKey)?.isPrimary) {
      throw new errors.E_INVALID_MODEL([
        `"${this.name}" has no primary key. Add "@column({ isPrimary: true })" to one of its properties`,
      ])
    }

    return new ModelQueryBuilder<Model>(this.$client(options), this)
  }

  /**
   * Aggregation pipeline. The callback of "match" uses the names of the model,
   * and the other stages use the ones of the database. It returns documents.
   */
  static pipeline<Row = Document>(options?: ModelOptions): PipelineBuilder<Row> {
    this.boot()
    const client = this.$client(options)

    return new PipelineBuilder<Row>(client, this.collection, this.$resolver, {
      modelName: this.name,
      lookupRelation: (name, as) => {
        const relation = this.$getRelation(name)
        const stages = relation.lookup(as, relation.newQuery(client).$toPipeline())
        return relation.isMany
          ? stages
          : [...stages, { $set: { [as]: { $arrayElemAt: [`$${as}`, 0] } } }]
      },
    })
  }

  /**
   * Runs a callback in a transaction. Give the transaction to the queries and to
   * the models, with the "client" option.
   */
  static transaction<Result>(
    callback: (trx: TransactionClient) => Promise<Result>,
    options?: ModelOptions & TransactionOptions
  ): Promise<Result> {
    const { client, connection, ...transactionOptions } = options ?? {}
    return this.$client({ client, connection }).transaction(callback, transactionOptions)
  }

  static before(event: ModelEvent, handler: (payload: any) => void | Promise<void>) {
    this.boot()
    this.$hooks.add(`before:${event}`, handler)
  }

  static after(event: ModelEvent, handler: (payload: any) => void | Promise<void>) {
    this.boot()
    this.$hooks.add(`after:${event}`, handler)
  }

  /**
   * Creates an instance from a document of the database
   */
  static $createFromDocument<Model extends ModelClass>(
    this: Model,
    document: Document,
    options?: ModelOptions
  ): InstanceType<Model> {
    const instance = new this() as InstanceType<Model>
    instance.$consumeDocument(document)
    instance.$hydrateOriginals()
    instance.$setOptions(options)
    instance.$isPersisted = true
    instance.$isLocal = false
    return instance
  }

  /**
   * Creates an instance without saving it
   */
  static $newUp<Model extends ModelClass>(
    this: Model,
    values: object,
    options?: ModelAssignOptions
  ): InstanceType<Model> {
    const instance = new this() as InstanceType<Model>
    instance.merge(values, options?.allowExtraProperties)
    instance.$setOptions(options)
    return instance
  }

  static async create<Model extends ModelClass>(
    this: Model,
    values: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    return this.$newUp(values, options).save()
  }

  /**
   * Creates a model without calling the hooks
   */
  static async createQuietly<Model extends ModelClass>(
    this: Model,
    values: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    return this.$newUp(values, options).saveQuietly()
  }

  /**
   * Creates many models with a single insert. When one of them is rejected, the
   * previous ones are still created. Use a transaction to create all or none.
   */
  static async createMany<Model extends ModelClass>(
    this: Model,
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    const models = values.map((item) => this.$newUp(item, options))
    await this.$insertMany(models, true, options)
    return models
  }

  static async createManyQuietly<Model extends ModelClass>(
    this: Model,
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    const models = values.map((item) => this.$newUp(item, options))
    await this.$insertMany(models, false, options)
    return models
  }

  static async $insertMany(models: BaseModel[], runHooks: boolean, options?: ModelOptions) {
    if (!models.length) {
      return
    }

    for (const model of models) {
      model.$applyDefaults()
      if (runHooks) {
        await this.$hooks.runner('before:create').run(model)
        await this.$hooks.runner('before:save').run(model)
      }
      model.$prepareForInsert()
    }

    const documents = models.map((model) => model.$toDocument())
    const { insertedIds } = await (this as ModelClass).query(options).insertMany(documents)
    models.forEach((model, index) => model.$markAsPersisted(insertedIds[index]))

    if (runHooks) {
      for (const model of models) {
        await this.$hooks.runner('after:create').run(model)
        await this.$hooks.runner('after:save').run(model)
      }
    }
  }

  /**
   * Sends many writes at once, without calling the hooks
   */
  static bulk<Model extends ModelClass>(
    this: Model,
    callback: (bulk: BulkBuilder) => void,
    options: BulkOptions & ModelOptions = {}
  ): Promise<BulkWriteResult> {
    const { ordered = true, ...modelOptions } = options
    return this.query(modelOptions).bulk(callback, { ordered })
  }

  static find<Model extends ModelClass>(
    this: Model,
    id: unknown,
    options?: ModelOptions
  ): Promise<InstanceType<Model> | null> {
    return this.findBy(this.primaryKey, id, options)
  }

  static findOrFail<Model extends ModelClass>(
    this: Model,
    id: unknown,
    options?: ModelOptions
  ): Promise<InstanceType<Model>> {
    return this.findByOrFail(this.primaryKey, id, options)
  }

  static findBy<Model extends ModelClass>(
    this: Model,
    conditions: Record<string, unknown>,
    options?: ModelOptions
  ): Promise<InstanceType<Model> | null>
  static findBy<Model extends ModelClass>(
    this: Model,
    field: string,
    value: unknown,
    options?: ModelOptions
  ): Promise<InstanceType<Model> | null>
  static async findBy(this: ModelClass, ...args: any[]): Promise<any> {
    return this.$findByQuery(args).first()
  }

  static findByOrFail<Model extends ModelClass>(
    this: Model,
    conditions: Record<string, unknown>,
    options?: ModelOptions
  ): Promise<InstanceType<Model>>
  static findByOrFail<Model extends ModelClass>(
    this: Model,
    field: string,
    value: unknown,
    options?: ModelOptions
  ): Promise<InstanceType<Model>>
  static async findByOrFail(this: ModelClass, ...args: any[]): Promise<any> {
    return this.$findByQuery(args).firstOrFail()
  }

  static findManyBy<Model extends ModelClass>(
    this: Model,
    conditions: Record<string, unknown>,
    options?: ModelOptions
  ): Promise<InstanceType<Model>[]>
  static findManyBy<Model extends ModelClass>(
    this: Model,
    field: string,
    value: unknown,
    options?: ModelOptions
  ): Promise<InstanceType<Model>[]>
  static async findManyBy(this: ModelClass, ...args: any[]): Promise<any> {
    return this.$findByQuery(args).exec()
  }

  static $findByQuery(this: ModelClass, args: any[]) {
    return typeof args[0] === 'string'
      ? this.query(args[2]).where(args[0], args[1])
      : this.query(args[1]).where(args[0])
  }

  /**
   * Finds many models by primary key, in no particular order
   */
  static async findMany<Model extends ModelClass>(
    this: Model,
    ids: unknown[],
    options?: ModelOptions
  ): Promise<InstanceType<Model>[]> {
    return this.query(options).whereIn(this.primaryKey, ids).exec()
  }

  static first<Model extends ModelClass>(
    this: Model,
    options?: ModelOptions
  ): Promise<InstanceType<Model> | null> {
    return this.query(options).first()
  }

  static firstOrFail<Model extends ModelClass>(
    this: Model,
    options?: ModelOptions
  ): Promise<InstanceType<Model>> {
    return this.query(options).firstOrFail()
  }

  /**
   * All the models, starting with the latest
   */
  static all<Model extends ModelClass>(
    this: Model,
    options?: ModelOptions
  ): Promise<InstanceType<Model>[]> {
    const query = this.query(options)
    return query.orderBy(this.primaryKey, 'desc').exec()
  }

  static async firstOrNew<Model extends ModelClass>(
    this: Model,
    search: Attributes<Model>,
    values?: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    const model = await this.query(options).where(search).first()
    return model ?? this.$newUp({ ...search, ...values }, options)
  }

  /**
   * Finds a model, or creates it. Add a unique index on the search attributes to
   * be safe when it is called many times in parallel.
   */
  static async firstOrCreate<Model extends ModelClass>(
    this: Model,
    search: Attributes<Model>,
    values?: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    const model = await this.firstOrNew(search, values, options)
    if (model.$isPersisted) {
      return model
    }

    try {
      return await model.save()
    } catch (error) {
      return this.$recoverFromDuplicate(error as Error, search, options)
    }
  }

  static async updateOrCreate<Model extends ModelClass>(
    this: Model,
    search: Attributes<Model>,
    values: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    const model = await this.firstOrNew(search, undefined, options)
    model.merge(values, options?.allowExtraProperties)
    if (model.$isPersisted) {
      return model.save()
    }

    try {
      return await model.save()
    } catch (error) {
      const existing = await this.$recoverFromDuplicate(error as Error, search, options)
      return existing.merge(values, options?.allowExtraProperties).save()
    }
  }

  /**
   * Someone else may create the model after we looked for it
   */
  static async $recoverFromDuplicate<Model extends ModelClass>(
    this: Model,
    error: Error,
    search: Attributes<Model>,
    options?: ModelOptions
  ): Promise<InstanceType<Model>> {
    /**
     * The failure of an operation aborts the whole transaction
     */
    if (!(error instanceof errors.E_UNIQUE_VIOLATION) || options?.client?.isTransaction) {
      throw error
    }

    const existing = await this.query(options).where(search).first()
    if (!existing) {
      throw error
    }
    return existing
  }

  /**
   * Finds the models that have the same unique keys as the given values, and
   * creates instances for the missing ones.
   */
  static async fetchOrNewUpMany<Model extends ModelClass>(
    this: Model,
    uniqueKeys: string | string[],
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    const names = [uniqueKeys].flat()
    const candidates = values.map((item) => this.$newUp(item, options))
    const identify = (model: any) => JSON.stringify(names.map((name) => keyOf(model[name])))

    for (const name of names) {
      if (candidates.some((model: any) => model[name] === undefined || model[name] === null)) {
        throw new errors.E_INVALID_MODEL([`Missing value for the unique key "${name}"`])
      }
    }
    if (!candidates.length) {
      return []
    }

    const query = this.query(options)
    names.forEach((name) =>
      query.whereIn(
        name,
        candidates.map((model: any) => model[name])
      )
    )

    const rows = await query.exec()
    const existing = new Map(rows.map((model) => [identify(model), model]))
    return candidates.map((model) => existing.get(identify(model)) ?? model)
  }

  static async fetchOrCreateMany<Model extends ModelClass>(
    this: Model,
    uniqueKeys: string | string[],
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    const models = await this.fetchOrNewUpMany(uniqueKeys, values, options)
    await this.$insertMany(
      models.filter((model) => !model.$isPersisted),
      true,
      options
    )
    return models
  }

  static async updateOrCreateMany<Model extends ModelClass>(
    this: Model,
    uniqueKeys: string | string[],
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    const models = await this.fetchOrNewUpMany(uniqueKeys, values, options)
    const missing = models.filter((model) => !model.$isPersisted)

    for (const [index, model] of models.entries()) {
      if (model.$isPersisted) {
        await model.merge(values[index], options?.allowExtraProperties).save()
      }
    }

    await this.$insertMany(missing, true, options)
    return models
  }

  /**
   * Deletes all the documents, and keeps the indexes
   */
  static async truncate(options?: ModelOptions): Promise<void> {
    await (this as ModelClass).query(options).delete()
  }

  $isPersisted = false
  $isDeleted = false

  /**
   * True when the instance has not been fetched from the database
   */
  $isLocal = true
  $connection?: string
  $trx?: TransactionClient

  get $primaryKeyValue(): any {
    return this.$attributes[(this.constructor as ModelClass).primaryKey]
  }

  get $isNew(): boolean {
    return !this.$isPersisted
  }

  $setOptions(options?: ModelOptions) {
    if (options?.connection) {
      this.$connection = options.connection
    }
    if (options?.client) {
      this.$useClient(options.client)
    }
  }

  $useClient(client: QueryClient) {
    this.$connection = client.connectionName
    if (client instanceof TransactionClient) {
      this.useTransaction(client)
    }
  }

  /**
   * Uses the transaction until it is completed
   */
  useTransaction(trx: TransactionClient): this {
    if (this.$trx === trx) {
      return this
    }

    const release = () => {
      if (this.$trx === trx) {
        this.$trx = undefined
      }
    }

    this.$trx = trx
    trx.after('commit', release).after('rollback', release)
    return this
  }

  useConnection(connection: string): this {
    this.$connection = connection
    return this
  }

  get $client(): QueryClient {
    return this.$trx ?? (this.constructor as ModelClass).$client({ connection: this.$connection })
  }

  /**
   * Called on the target of the proxy, which has no private methods
   */
  override $setAttribute(name: string, value: unknown) {
    if (this.$isDeleted) {
      throw new errors.E_MODEL_DELETED()
    }
    super.$setAttribute(name, value)
  }

  /**
   * Query for the document of the instance
   */
  $instanceQuery(): ModelQueryBuilder<ModelClass> {
    const Model = this.constructor as ModelClass
    const id = this.$original[Model.primaryKey] ?? this.$primaryKeyValue
    return Model.query({ client: this.$client }).$constrain({
      ...this.$shardFilter(),
      _id: this.$prepareAttribute(Model.primaryKey, id),
    })
  }

  /**
   * Values of the shard key, as they are stored in the database. An attribute
   * that has not been fetched is left out, since its value is not known.
   */
  $shardFilter(): Document {
    const Model = this.constructor as ModelClass
    const filter: Document = {}

    for (const path of [Model.shardKey ?? []].flat()) {
      const [name, ...rest] = path.split('.')
      if (!Model.$columns.has(name)) {
        throw new errors.E_INVALID_MODEL([
          `The shard key "${path}" is not defined as a column on "${Model.name}" model`,
        ])
      }

      const field = Model.$resolver.field(path)
      const nested = field.split('.').slice(1)
      const value = nested.reduce<any>(
        (current, key) => current?.[key],
        this.$prepareAttribute(name, this.$original[name])
      )

      if (value !== undefined && nested.length === rest.length) {
        filter[field] = value
      }
    }

    return filter
  }

  $prepareForInsert() {
    const Model = this.constructor as ModelClass
    this.$normalizeEmbedded()

    const now = new Date()
    for (const [name, column] of Model.$columns) {
      if (column.isVersion) {
        this.$attributes[name] = 1
      } else if (column.autoCreate && !this.$attributes[name]) {
        this.$attributes[name] = column.autoCreate(now)
      }
    }
  }

  $markAsPersisted(id: unknown) {
    const { primaryKey } = this.constructor as ModelClass
    if (this.$attributes[primaryKey] === undefined) {
      this.$attributes[primaryKey] = id
    }

    this.$hydrateOriginals()
    this.$isPersisted = true
  }

  async $insert() {
    const Model = this.constructor as ModelClass
    this.$prepareForInsert()

    const { insertedId } = await Model.query({ client: this.$client }).insert(this.$toDocument())
    this.$markAsPersisted(insertedId)
  }

  async $update() {
    const Model = this.constructor as ModelClass
    const now = new Date()

    for (const [name, column] of Model.$columns) {
      if (column.autoUpdate) {
        this.$attributes[name] = column.autoUpdate(now)
      }
    }

    const changes: { $set: Document; $unset: Document } = { $set: {}, $unset: {} }
    for (const [name, value] of Object.entries(this.$dirty)) {
      const { columnName, isVersion } = Model.$columns.get(name)!
      if (!isVersion) {
        const before = this.$prepareAttribute(name, this.$original[name])
        diffValues(columnName, before, this.$prepareAttribute(name, value), changes)
      }
    }

    const query = this.$instanceQuery()
    const version = [...Model.$columns].find(([, column]) => column.isVersion)
    const update: Document = Object.fromEntries(
      Object.entries(changes).filter(([, fields]) => Object.keys(fields).length > 0)
    )

    if (version) {
      const [name, { columnName }] = version
      query.$constrain({ [columnName]: this.$original[name] ?? null })
      update.$inc = { [columnName]: 1 }
    }

    if (Object.keys(update).length) {
      const { matchedCount } = await query.updateOne((builder) => builder.raw(update))
      if (version && !matchedCount) {
        throw new errors.E_STALE_MODEL([Model.name])
      }
    }

    if (version) {
      this.$attributes[version[0]] = (this.$original[version[0]] ?? 0) + 1
    }
    this.$hydrateOriginals()
  }

  /**
   * Creates the document, or updates the fields that changed
   */
  async save(): Promise<this> {
    this.#ensureNotDeleted()
    const { $hooks } = this.constructor as ModelClass
    const event = this.$isPersisted ? 'update' : 'create'

    if (event === 'create') {
      this.$applyDefaults()
    }
    this.$normalizeEmbedded()

    await $hooks.runner(`before:${event}`).run(this)
    await $hooks.runner('before:save').run(this)

    if (event === 'create') {
      await this.$insert()
    } else if (this.$isDirty) {
      await this.$update()
    } else {
      return this
    }

    await $hooks.runner(`after:${event}`).run(this)
    await $hooks.runner('after:save').run(this)
    return this
  }

  /**
   * Same as "save", without calling the hooks
   */
  async saveQuietly(): Promise<this> {
    this.#ensureNotDeleted()

    if (!this.$isPersisted) {
      this.$applyDefaults()
      await this.$insert()
      return this
    }

    this.$normalizeEmbedded()
    if (this.$isDirty) {
      await this.$update()
    }
    return this
  }

  async delete(): Promise<void> {
    const { $hooks } = this.constructor as ModelClass
    this.#ensureNotDeleted()

    await $hooks.runner('before:delete').run(this)
    await this.$instanceQuery().delete()
    this.$isDeleted = true
    await $hooks.runner('after:delete').run(this)
  }

  async deleteQuietly(): Promise<void> {
    this.#ensureNotDeleted()
    await this.$instanceQuery().delete()
    this.$isDeleted = true
  }

  /**
   * Fetches the current values from the database
   */
  async refresh(): Promise<this> {
    this.#ensureNotDeleted()
    if (!this.$isPersisted) {
      return this
    }

    const [document] = await this.$instanceQuery().$fetch()
    if (!document) {
      throw new errors.E_ROW_NOT_FOUND()
    }

    this.$attributes = {}
    this.$consumeDocument(document)
    this.$hydrateOriginals()
    return this
  }

  #ensureNotDeleted() {
    if (this.$isDeleted) {
      throw new errors.E_MODEL_DELETED()
    }
  }

  #ensurePersisted(method: string) {
    if (!this.$isPersisted) {
      throw new errors.E_INVALID_MODEL([`Cannot call "${method}" before the model is saved`])
    }
  }

  /**
   * Loads a relationship. See the "preload" method of the query builder
   */
  async load<Name extends RelationNames<this> | `${string}.${string}`>(
    name: Name,
    callback?: Name extends keyof this
      ? (query: RelatedQuery<this[Name]>) => void
      : RelationCallback
  ): Promise<this> {
    this.#ensureNotDeleted()
    this.#ensurePersisted('load')

    const preloader = new Preloader(this.constructor as ModelClass)
    await preloader.load(name, callback as RelationCallback).process([this], this.$client)
    return this
  }

  /**
   * Loads a relationship, unless it has been loaded already
   */
  async loadOnce(name: RelationNames<this>): Promise<this> {
    return Object.hasOwn(this.$preloaded, name) ? this : this.load(name as any)
  }

  /**
   * Adds the number of related models to "$extras"
   */
  async loadCount<Name extends RelationNames<this>>(
    name: Name,
    callback?: (query: RelatedQuery<this[Name]>) => void,
    alias: string = `${name}_count`
  ): Promise<this> {
    this.#ensurePersisted('loadCount')

    const query = this.$instanceQuery().selectRaw({ _id: 1, [alias]: 1 })
    query.withCount(name as never, callback as never, alias)
    const [document] = await query.$fetch()
    this.$extras[alias] = document?.[alias] ?? 0
    return this
  }

  /**
   * API to query and to change the models of a relationship
   */
  related<Name extends RelationNames<this>>(name: Name): RelationClient<this[Name]> {
    this.#ensureNotDeleted()
    const relation = (this.constructor as ModelClass).$getRelation(name)
    return relation.client(this, this.$client) as RelationClient<this[Name]>
  }
}

/**
 * Declares a query scope
 */
export function scope<Callback extends (query: ModelQueryBuilder<any>, ...args: any[]) => void>(
  callback: Callback
): QueryScope<Callback> {
  return Object.assign(callback, { isQueryScope: true as const })
}
