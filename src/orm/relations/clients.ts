import type { AnyBulkWriteOperation, Document } from 'mongodb'

import { type MorphTo } from './morph_to.ts'
import * as errors from '../../errors.ts'
import type { MorphMany } from './keyed.ts'
import { keyOf, uniqueKeys } from './relation.ts'
import type { BaseModel } from '../base_model.ts'
import { rawResolver } from '../../query/filter_builder.ts'
import type { QueryClient } from '../../client/query_client.ts'
import type { ModelQueryBuilder } from '../model_query_builder.ts'
import type { HasManyThrough, ManyToMany } from './through.ts'
import type { BelongsTo, HasMany, ReferMany } from './keyed.ts'
import type { ModelAssignOptions, ModelAttributes, ModelClass } from '../../types/model.ts'

type Attributes<Model extends ModelClass> = Partial<ModelAttributes<InstanceType<Model>>>

/**
 * Ids, models, or both
 */
type References = unknown | unknown[]

/**
 * Extra fields of the pivot collection, by id of the related model
 */
type PivotAttributes = Record<string, Record<string, unknown>>

abstract class RelationClientBase {
  constructor(
    protected readonly owner: BaseModel,
    protected readonly queryClient: QueryClient
  ) {}

  /**
   * The owner must exist before the models that reference it
   */
  protected async persistOwner() {
    if (!this.owner.$isPersisted) {
      await this.owner.save()
    }
  }

  protected useClient(model: BaseModel) {
    model.$useClient(this.queryClient)
  }
}

abstract class HasClient<Model extends ModelClass> extends RelationClientBase {
  constructor(
    protected readonly relation: HasMany | MorphMany,
    owner: BaseModel,
    client: QueryClient
  ) {
    super(owner, client)
  }

  /**
   * Attributes that link a model to its owner
   */
  protected get link(): any {
    return {
      [this.relation.foreignKey]: (this.owner as any)[this.relation.localKey],
      ...this.relation.extraAttributes(),
    }
  }

  query(): ModelQueryBuilder<Model> {
    return this.relation
      .newQuery(this.queryClient)
      .$constrain(this.relation.filterFor([this.owner]))
  }

  async create(
    values: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    await this.persistOwner()
    return this.relation
      .relatedModel()
      .create({ ...values, ...this.link }, { ...options, client: this.queryClient }) as any
  }

  async save(model: InstanceType<Model>): Promise<void> {
    await this.persistOwner()
    this.useClient(model)
    await model.merge(this.link).save()
  }

  async firstOrCreate(
    search: Attributes<Model>,
    values?: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    await this.persistOwner()
    return this.relation.relatedModel().firstOrCreate({ ...search, ...this.link }, values as any, {
      ...options,
      client: this.queryClient,
    }) as any
  }

  async updateOrCreate(
    search: Attributes<Model>,
    values: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    await this.persistOwner()
    return this.relation.relatedModel().updateOrCreate({ ...search, ...this.link }, values as any, {
      ...options,
      client: this.queryClient,
    }) as any
  }
}

export class HasOneClient<Model extends ModelClass> extends HasClient<Model> {}

export class HasManyClient<Model extends ModelClass> extends HasClient<Model> {
  async createMany(
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    await this.persistOwner()
    return this.relation.relatedModel().createMany(
      values.map((item) => ({ ...item, ...this.link })),
      { ...options, client: this.queryClient }
    ) as any
  }

  async saveMany(models: InstanceType<Model>[]): Promise<void> {
    for (const model of models) {
      await this.save(model)
    }
  }
}

export class BelongsToClient<Model extends ModelClass> extends RelationClientBase {
  constructor(
    protected readonly relation: BelongsTo,
    owner: BaseModel,
    client: QueryClient
  ) {
    super(owner, client)
  }

  query(): ModelQueryBuilder<Model> {
    return this.relation
      .newQuery(this.queryClient)
      .$constrain(this.relation.filterFor([this.owner]))
  }

  /**
   * Changes the related model, and saves the owner
   */
  async associate(model: InstanceType<Model>): Promise<void> {
    if (!model.$isPersisted) {
      this.useClient(model)
      await model.save()
    }

    const owner = this.owner as any
    owner[this.relation.localKey] = (model as any)[this.relation.foreignKey]
    await owner.save()
    owner.$preloaded[this.relation.name] = model
  }

  async dissociate(): Promise<void> {
    const owner = this.owner as any
    owner[this.relation.localKey] = null
    await owner.save()
    owner.$preloaded[this.relation.name] = null
  }
}

export class MorphToClient<Model extends ModelClass> extends RelationClientBase {
  constructor(
    protected readonly relation: MorphTo,
    owner: BaseModel,
    client: QueryClient
  ) {
    super(owner, client)
  }

  query(): ModelQueryBuilder<Model> {
    const { typeKey, idKey, label } = this.relation
    const owner = this.owner as any

    if (!owner[typeKey] || !owner[idKey]) {
      throw new errors.E_INVALID_RELATION([label, 'It does not reference any model'])
    }
    return this.relation.queryFor(owner[typeKey], [owner[idKey]], this.queryClient) as any
  }

  async associate(model: InstanceType<Model>): Promise<void> {
    const Model = model.constructor as ModelClass
    this.relation.modelFor(Model.$morphType)

    if (!model.$isPersisted) {
      this.useClient(model)
      await model.save()
    }

    const owner = this.owner as any
    owner[this.relation.typeKey] = Model.$morphType
    owner[this.relation.idKey] = model.$primaryKeyValue
    await owner.save()
    owner.$preloaded[this.relation.name] = model
  }

  async dissociate(): Promise<void> {
    const owner = this.owner as any
    owner[this.relation.typeKey] = null
    owner[this.relation.idKey] = null
    await owner.save()
    owner.$preloaded[this.relation.name] = null
  }
}

export class ReferManyClient<Model extends ModelClass> extends RelationClientBase {
  constructor(
    protected readonly relation: ReferMany,
    owner: BaseModel,
    client: QueryClient
  ) {
    super(owner, client)
  }

  #toKeys(references: References): unknown[] {
    const { foreignKey } = this.relation
    const { value } = this.relation.relatedModel().$resolver

    return uniqueKeys(
      [references]
        .flat()
        .map((item: any) => value(foreignKey, item?.$attributes ? item[foreignKey] : item))
    )
  }

  /**
   * Applies the change in the database, and then on the instance. Other changes
   * made to the owner are not saved.
   */
  async #change(update: Document, keys: unknown[]) {
    const { localKey, localColumn } = this.relation
    const Owner = this.owner.constructor as ModelClass

    await this.persistOwner()
    await Owner.query({ client: this.queryClient })
      .whereRaw({ _id: this.owner.$primaryKeyValue })
      .updateOne((builder) =>
        builder.raw({ [Object.keys(update)[0]]: { [localColumn]: Object.values(update)[0] } })
      )

    this.owner.$setAttribute(localKey, keys)
    this.owner.$original[localKey] = [...keys]
  }

  get #currentKeys(): unknown[] {
    return (this.owner as any)[this.relation.localKey] ?? []
  }

  query(): ModelQueryBuilder<Model> {
    return this.relation
      .newQuery(this.queryClient)
      .$constrain(this.relation.filterFor([this.owner]))
  }

  /**
   * Adds references. The existing ones are not duplicated.
   */
  async attach(references: References): Promise<void> {
    const keys = this.#toKeys(references)
    await this.#change({ $addToSet: { $each: keys } }, uniqueKeys([...this.#currentKeys, ...keys]))
  }

  /**
   * Removes the given references, or all of them
   */
  async detach(references?: References): Promise<void> {
    if (references === undefined) {
      return this.sync([])
    }

    const keys = this.#toKeys(references)
    const removed = new Set(keys.map(keyOf))
    await this.#change(
      { $pullAll: keys },
      this.#currentKeys.filter((key) => !removed.has(keyOf(key)))
    )
  }

  /**
   * Replaces the references
   */
  async sync(references: References): Promise<void> {
    const keys = this.#toKeys(references)
    await this.#change({ $set: keys }, keys)
  }

  async create(
    values: Attributes<Model>,
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    const [model] = await this.createMany([values], options)
    return model
  }

  async createMany(
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    const models = await this.relation
      .relatedModel()
      .createMany(values as any, { ...options, client: this.queryClient })
    await this.attach(models)
    return models as any
  }
}

export class HasManyThroughClient<Model extends ModelClass> extends RelationClientBase {
  constructor(
    protected readonly relation: HasManyThrough | ManyToMany,
    owner: BaseModel,
    client: QueryClient
  ) {
    super(owner, client)
  }

  /**
   * The links are fetched when the query is executed, so they are not part of
   * the output of "toMQL".
   */
  query(): ModelQueryBuilder<Model> {
    return this.relation
      .newQuery(this.queryClient)
      .$constrain(() => this.relation.filterFor(this.owner, this.queryClient))
  }
}

export class ManyToManyClient<Model extends ModelClass> extends HasManyThroughClient<Model> {
  declare protected readonly relation: ManyToMany

  /**
   * Query builder for the documents that link the owner to the related models
   */
  pivotQuery() {
    return this.queryClient
      .from(this.relation.linkCollection)
      .whereRaw({ [this.relation.linkLocalColumn]: this.#ownerKey })
  }

  get #ownerKey(): unknown {
    return (this.owner as any)[this.relation.localKey]
  }

  /**
   * Reads ids, models, or an object whose keys are the ids and whose values are
   * the attributes of the pivot
   */
  #toLinks(references: References | PivotAttributes) {
    const { relatedKey } = this.relation
    const { value } = this.relation.relatedModel().$resolver
    const isMap =
      Object.prototype.toString.call(references) === '[object Object]' &&
      !(references as any)._bsontype &&
      !(references as any).$attributes

    const entries: [unknown, Record<string, unknown>][] = isMap
      ? Object.entries(references as PivotAttributes)
      : [references].flat().map((item: any) => [item?.$attributes ? item[relatedKey] : item, {}])

    return new Map(
      entries.map(([id, attributes]) => {
        const key = value(relatedKey, id)
        return [keyOf(key), { key, attributes }]
      })
    )
  }

  /**
   * Links the models. An existing link is updated with the given attributes.
   */
  async attach(references: References | PivotAttributes): Promise<void> {
    await this.persistOwner()

    const { linkCollection, linkLocalColumn, linkRelatedColumn, timestamps } = this.relation
    const now = new Date()

    const operations = [...this.#toLinks(references).values()].map(
      ({ key, attributes }): AnyBulkWriteOperation => {
        const values = {
          ...(rawResolver.value('', attributes) as Document),
          ...(timestamps.updatedAt && { [timestamps.updatedAt]: now }),
        }
        const filter = { [linkLocalColumn]: this.#ownerKey, [linkRelatedColumn]: key }

        return {
          updateOne: {
            filter,
            update: {
              ...(Object.keys(values).length && { $set: values }),
              $setOnInsert: {
                ...filter,
                ...(timestamps.createdAt && { [timestamps.createdAt]: now }),
              },
            } as Document,
            upsert: true,
          },
        }
      }
    )

    if (operations.length) {
      await this.queryClient.from(linkCollection).bulkWrite(operations)
    }
  }

  /**
   * Removes the links to the given models, or all of them
   */
  async detach(references?: References): Promise<void> {
    const query = this.pivotQuery()

    if (references !== undefined) {
      const keys = [...this.#toLinks(references).values()].map(({ key }) => key)
      query.whereRaw({ [this.relation.linkRelatedColumn]: { $in: keys } })
    }
    await query.delete()
  }

  /**
   * Links the given models only. Use a transaction to do it atomically.
   */
  async sync(references: References | PivotAttributes, detach: boolean = true): Promise<void> {
    const links = this.#toLinks(references)

    if (detach) {
      await this.pivotQuery()
        .whereRaw({
          [this.relation.linkRelatedColumn]: { $nin: [...links.values()].map(({ key }) => key) },
        })
        .delete()
    }
    await this.attach(references)
  }

  async save(model: InstanceType<Model>, pivotAttributes: Record<string, unknown> = {}) {
    await this.persistOwner()
    this.useClient(model)
    await model.save()
    await this.#attachModel(model, pivotAttributes)
  }

  async #attachModel(model: any, attributes: Record<string, unknown>) {
    await this.attach({ [String(model[this.relation.relatedKey])]: attributes })
  }

  async create(
    values: Attributes<Model>,
    pivotAttributes: Record<string, unknown> = {},
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>> {
    await this.persistOwner()
    const model = await this.relation
      .relatedModel()
      .create(values as any, { ...options, client: this.queryClient })
    await this.#attachModel(model, pivotAttributes)
    return model as any
  }

  async createMany(
    values: Attributes<Model>[],
    options?: ModelAssignOptions
  ): Promise<InstanceType<Model>[]> {
    await this.persistOwner()
    const models = await this.relation
      .relatedModel()
      .createMany(values as any, { ...options, client: this.queryClient })
    await this.attach(models)
    return models as any
  }
}
