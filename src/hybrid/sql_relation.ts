import { ObjectId, UUID } from 'mongodb'
import type { Document } from 'mongodb'
import string from '@poppinss/utils/string'

import * as errors from '../errors.ts'
import type { BaseModel } from '../orm/base_model.ts'
import type { ModelCore } from '../orm/model_core.ts'
import type { QueryClient } from '../client/query_client.ts'
import type { HybridRelationOptions, LucidModelLike } from './types.ts'
import { columnNameOf, Relation, uniqueKeys } from '../orm/relations/relation.ts'

type SqlRelationType = 'sqlHasOne' | 'sqlHasMany' | 'sqlBelongsTo'

/**
 * SQL databases have no type for the ids of MongoDB, so they are stored as
 * strings
 */
export function toSqlValue(value: unknown): unknown {
  return value instanceof ObjectId || value instanceof UUID ? value.toString() : value
}

/**
 * Manages the Lucid models related to a MongoDB model
 */
export class SqlRelationClient {
  constructor(
    private readonly relation: SqlRelation,
    private readonly owner: any
  ) {}

  query(): any {
    return this.relation.sqlQuery([this.owner])
  }

  /**
   * Creates a related model. Use "associate" for a "sqlBelongsTo" relationship.
   */
  async create(values: Record<string, unknown>, options?: any): Promise<any> {
    if (this.relation.type === 'sqlBelongsTo') {
      throw new errors.E_INVALID_RELATION([this.relation.label, 'Use "associate" instead'])
    }
    if (!this.owner.$isPersisted) {
      await this.owner.save()
    }

    const { localKey, foreignKey } = this.relation
    return this.relation
      .sqlModel()
      .create({ ...values, [foreignKey]: toSqlValue(this.owner[localKey]) }, options)
  }

  /**
   * References a Lucid model, and saves the owner
   */
  async associate(model: any): Promise<void> {
    if (this.relation.type !== 'sqlBelongsTo') {
      throw new errors.E_INVALID_RELATION([this.relation.label, 'Use "create" instead'])
    }
    if (!model.$isPersisted) {
      await model.save()
    }

    this.owner[this.relation.localKey] = model[this.relation.foreignKey]
    await this.owner.save()
    this.owner.$preloaded[this.relation.name] = model
  }

  async dissociate(): Promise<void> {
    if (this.relation.type !== 'sqlBelongsTo') {
      throw new errors.E_INVALID_RELATION([this.relation.label, 'It is not a "sqlBelongsTo"'])
    }

    this.owner[this.relation.localKey] = null
    await this.owner.save()
    this.owner.$preloaded[this.relation.name] = null
  }
}

/**
 * Relationship from a MongoDB model to a Lucid model. The models are fetched
 * with a separate query, so it can be preloaded, but not used to filter or count.
 */
export class SqlRelation extends Relation<HybridRelationOptions & { type: SqlRelationType }> {
  declare localKey: string
  declare foreignKey: string

  get type(): any {
    return this.options.type
  }

  get isMany() {
    return this.options.type === 'sqlHasMany'
  }

  sqlModel(): LucidModelLike {
    const Model = this.related()
    if (typeof Model?.query !== 'function' || typeof Model.boot !== 'function') {
      throw new errors.E_INVALID_RELATION([this.label, 'The related model is not a Lucid model'])
    }

    Model.boot()
    return Model
  }

  protected resolveKeys() {
    const Model = this.sqlModel()
    const isOwned = this.options.type === 'sqlBelongsTo'
    const keyFor = (model: { name: string; primaryKey: string }) =>
      string.camelCase(`${model.name}_${model.primaryKey}`)

    this.localKey = isOwned
      ? (this.options.foreignKey ?? keyFor(Model))
      : (this.options.localKey ?? this.model.primaryKey)
    this.foreignKey = isOwned
      ? (this.options.localKey ?? Model.primaryKey)
      : (this.options.foreignKey ?? keyFor(this.model))

    columnNameOf(this.label, this.model, this.localKey)
    if (!Model.$hasColumn(this.foreignKey)) {
      throw new errors.E_INVALID_RELATION([
        this.label,
        `"${this.foreignKey}" is not defined as a column on "${Model.name}" model`,
      ])
    }
  }

  /**
   * Lucid query for the models related to the owners
   */
  sqlQuery(owners: any[], callback?: (query: any) => void): any {
    const keys = uniqueKeys(owners.map((owner) => owner[this.localKey])).map(toSqlValue)
    const query = this.sqlModel().query()
    this.options.onQuery?.(query)
    callback?.(query)

    /**
     * Conditions joined with "or" must not escape from the relationship
     */
    return query.wrapExisting().whereIn(this.foreignKey, keys)
  }

  async load(owners: ModelCore[], _: QueryClient, callback?: (query: any) => void) {
    const hasKeys = owners.some((owner: any) => owner[this.localKey] ?? false)
    const models: any[] = hasKeys ? await this.sqlQuery(owners, callback) : []

    const groups = new Map<string, any[]>()
    for (const model of models) {
      const key = String(model[this.foreignKey])
      groups.set(key, [...(groups.get(key) ?? []), model])
    }

    for (const owner of owners as any[]) {
      const key = owner[this.localKey]
      const related = key === null || key === undefined ? [] : groups.get(String(key))
      this.assign(owner, related ?? [])
    }
  }

  /**
   * There is no MongoDB query for these models. It is called to filter and count
   */
  override newQuery(): never {
    return this.lookup('', [])
  }

  lookup(_: string, __: Document[]): never {
    throw new errors.E_INVALID_RELATION([
      this.label,
      'It is stored in a SQL database, so it can not be used to filter or count',
    ])
  }

  client(owner: BaseModel): SqlRelationClient {
    return new SqlRelationClient(this, owner)
  }
}
