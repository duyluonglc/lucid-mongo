/*
 * Adapted from the factory builder and the factory relations of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { FactoryModel } from './factory_model.ts'
import type { BaseModel } from '../orm/base_model.ts'
import type { QueryClient } from '../client/query_client.ts'
import type { Relation } from '../orm/relations/relation.ts'
import type { MorphMany, ReferMany, BelongsTo, HasMany } from '../orm/relations/keyed.ts'
import type { ManyToMany } from '../orm/relations/through.ts'
import type { TransactionClient } from '../client/transaction_client.ts'
import type { ModelClass, ModelOptions } from '../types/model.ts'
import type {
  FactoryAttributes,
  FactoryContext,
  FactoryRelations,
  RelationBuilder,
} from '../types/factory.ts'

interface RelationRequest {
  name: string
  count: number
  callback?: (builder: any) => void
}

type PivotAttributes = Record<string, unknown> | Record<string, unknown>[]

/**
 * Relationships whose related models store the key of the parent
 */
const CHILD_RELATIONS = ['hasOne', 'hasMany', 'morphOne', 'morphMany']

/**
 * Makes and creates the models of a factory
 */
export class FactoryBuilder<
  Model extends ModelClass,
  States extends string = never,
  Relations extends FactoryRelations = {},
> {
  #options: ModelOptions = {}
  #ctx?: FactoryContext
  #relations: RelationRequest[] = []
  #states = new Set<string>()
  #taps: ((model: any, ctx: FactoryContext, builder: any) => void)[] = []
  #attributes: any = {}
  #recursiveAttributes: any = {}
  #pivotAttributes: PivotAttributes = {}
  #index = 0

  constructor(
    readonly factory: FactoryModel<Model, any, any>,
    /**
     * Model that owns the models of a relationship
     */
    readonly parent?: any
  ) {}

  connection(connection: string): this {
    this.#options.connection = connection
    return this
  }

  client(client: QueryClient): this {
    this.#options.client = client
    return this
  }

  /**
   * Shares the context of a parent factory
   */
  useCtx(ctx: FactoryContext): this {
    this.#ctx = ctx
    return this
  }

  apply(...states: States[]): this {
    states.forEach((state) => this.#states.add(state))
    return this
  }

  /**
   * Creates related models with the factory defined by "relation"
   */
  with<Name extends keyof Relations & string>(
    name: Name,
    count: number = 1,
    callback?: (builder: RelationBuilder<Relations[Name]>) => void
  ): this {
    this.factory.getRelation(name)
    this.#relations.push({ name, count, callback })
    return this
  }

  /**
   * Attributes that override the ones of the factory. Give a list to "makeMany"
   * and "createMany" to set them one by one
   */
  merge(attributes: FactoryAttributes<Model> | FactoryAttributes<Model>[]): this {
    this.#attributes = attributes
    return this
  }

  /**
   * Attributes given to this factory and to the ones of its relationships
   */
  mergeRecursive(attributes: any): this {
    this.#recursiveAttributes = attributes
    return this
  }

  /**
   * Fields of the pivot documents of a "manyToMany" relationship
   */
  pivotAttributes(attributes: PivotAttributes): this {
    this.#pivotAttributes = attributes
    return this
  }

  tap(callback: (model: InstanceType<Model>, ctx: FactoryContext, builder: this) => void): this {
    this.#taps.push(callback)
    return this
  }

  async make(): Promise<InstanceType<Model>> {
    const ctx = this.#ctx ?? (await this.factory.runtime.context(false))
    const model = await this.#compile(ctx)
    await this.#runHook('after:make', model, ctx)
    return model
  }

  async makeMany(count: number): Promise<InstanceType<Model>[]> {
    return this.#times(count, () => this.make())
  }

  /**
   * Makes a model that looks persisted, with its relationships. Nothing is saved
   */
  async makeStubbed(): Promise<InstanceType<Model>> {
    const ctx = this.#ctx ?? (await this.factory.runtime.context(true))
    const model = await this.#compile(ctx)

    await this.#runHook('after:make', model, ctx)
    await this.#runHook('before:makeStubbed', model, ctx)

    const { primaryKey } = this.factory.model
    ;(model as any)[primaryKey] = model.$primaryKeyValue ?? this.factory.runtime.nextId(model)

    for (const request of this.#relations) {
      await this.#stubRelation(model, request, ctx)
    }

    await this.#runHook('after:makeStubbed', model, ctx)
    return model
  }

  async makeStubbedMany(count: number): Promise<InstanceType<Model>[]> {
    return this.#times(count, () => this.makeStubbed())
  }

  /**
   * Saves a model and its relationships, within a transaction when the server
   * supports them
   */
  async create(): Promise<InstanceType<Model>> {
    return this.#persisting((ctx) => this.#createOne(ctx))
  }

  async createMany(count: number): Promise<InstanceType<Model>[]> {
    return this.#persisting((ctx) => this.#times(count, () => this.#createOne(ctx)))
  }

  /**
   * Value of "pivotAttributes", read by the parent factory
   */
  get $pivotAttributes(): PivotAttributes {
    return this.#pivotAttributes
  }

  async #times<Result>(count: number, callback: () => Promise<Result>): Promise<Result[]> {
    const results: Result[] = []
    for (let index = 0; index < count; index++) {
      this.#index = index
      results.push(await callback())
    }
    return results
  }

  async #persisting<Result>(callback: (ctx: FactoryContext) => Promise<Result>): Promise<Result> {
    if (this.#ctx) {
      return callback(this.#ctx)
    }

    const { runtime, model } = this.factory
    model.boot()
    const client = model.$client(this.#options)

    if (client.isTransaction) {
      return callback(await runtime.context(false, client as TransactionClient))
    }
    if (!(await runtime.supportsTransactions(client.connection))) {
      return callback(await runtime.context(false))
    }

    const trx = await client.transaction()
    try {
      const result = await callback(await runtime.context(false, trx))
      await trx.commit()
      return result
    } catch (error) {
      await trx.rollback()
      throw error
    }
  }

  #runHook(event: string, model: InstanceType<Model>, ctx: FactoryContext) {
    return this.factory.hooks.runner(event).run(this as any, model, ctx)
  }

  async #compile(ctx: FactoryContext): Promise<InstanceType<Model>> {
    const Model = this.factory.model
    const attributes = await this.factory.define(ctx)
    const model = this.factory.newUpModel(attributes, ctx, Model, this as any)

    model.$setOptions(ctx.$trx ? { client: ctx.$trx } : this.#options)

    const at = (value: any) => (Array.isArray(value) ? value[this.#index] : value)
    this.factory.mergeAttributes(
      model,
      { ...at(this.#recursiveAttributes), ...at(this.#attributes) },
      ctx,
      this as any
    )

    for (const state of this.#states) {
      await this.factory.getState(state)(model, ctx, this as any)
    }
    this.#taps.forEach((callback) => callback(model, ctx, this))

    return model
  }

  async #createOne(ctx: FactoryContext): Promise<InstanceType<Model>> {
    const model = await this.#compile(ctx)

    await this.#runHook('after:make', model, ctx)
    await this.#runHook('before:create', model, ctx)

    /**
     * The referenced models must exist before the one that references them
     */
    for (const request of this.#relations) {
      if (this.#relationOf(request.name).type === 'belongsTo') {
        await this.#createRelation(model, request, ctx)
      }
    }

    await model.save()

    for (const request of this.#relations) {
      if (this.#relationOf(request.name).type !== 'belongsTo') {
        await this.#createRelation(model, request, ctx)
      }
    }

    await this.#runHook('after:create', model, ctx)
    return model
  }

  #relationOf(name: string): Relation {
    return this.factory.model.$getRelation(name)
  }

  #relationBuilder(parent: any, { name, callback }: RelationRequest, ctx: FactoryContext) {
    const relation = this.#relationOf(name)
    const { factory } = this.factory.getRelation(name)().query()
    const builder = new FactoryBuilder<any>(factory, parent)

    if (this.#options.connection) {
      builder.connection(this.#options.connection)
    }
    callback?.(builder)

    if (CHILD_RELATIONS.includes(relation.type)) {
      const { foreignKey, localKey } = relation as HasMany
      const link = {
        [foreignKey]: parent[localKey],
        ...(relation as MorphMany).extraAttributes(),
      }
      builder.tap((related) => related.merge(link))
    }

    return builder.useCtx(ctx).mergeRecursive(this.#recursiveAttributes)
  }

  #setRelated(parent: any, relation: Relation, models: any[]) {
    parent.$preloaded[relation.name] = relation.isMany
      ? [...(parent.$preloaded[relation.name] ?? []), ...models]
      : models[0]
  }

  async #stubRelation(parent: BaseModel, request: RelationRequest, ctx: FactoryContext) {
    const relation = this.#relationOf(request.name)
    const builder = this.#relationBuilder(parent, request, ctx)
    const owner = parent as any
    const models: any[] = await builder.makeStubbedMany(relation.isMany ? request.count : 1)

    if (relation.type === 'belongsTo') {
      const { localKey, foreignKey } = relation as BelongsTo
      owner[localKey] = models[0][foreignKey]
    } else if (relation.type === 'referMany') {
      const { localKey, foreignKey } = relation as ReferMany
      owner[localKey] = [...(owner[localKey] ?? []), ...models.map((model) => model[foreignKey])]
    }

    this.#setRelated(owner, relation, models)
  }

  async #createRelation(parent: BaseModel, request: RelationRequest, ctx: FactoryContext) {
    const relation = this.#relationOf(request.name)
    const builder = this.#relationBuilder(parent, request, ctx)
    const owner = parent as any
    const models: any[] = await builder.createMany(relation.isMany ? request.count : 1)

    if (relation.type === 'belongsTo') {
      const { localKey, foreignKey } = relation as BelongsTo
      owner[localKey] = models[0][foreignKey]
    } else if (relation.type === 'referMany') {
      await (parent.related(request.name as never) as any).attach(models)
    } else if (relation.type === 'manyToMany') {
      const { relatedKey } = relation as ManyToMany
      const pivot = builder.$pivotAttributes
      const links = Object.fromEntries(
        models.map((model, index) => [
          String(model[relatedKey]),
          (Array.isArray(pivot) ? pivot[index] : pivot) ?? {},
        ])
      )
      await (parent.related(request.name as never) as any).attach(links)
    }

    this.#setRelated(owner, relation, models)
  }
}
