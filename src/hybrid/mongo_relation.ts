import string from '@poppinss/utils/string'

import * as errors from '../errors.ts'
import type { ModelClass } from '../types/model.ts'
import type { HybridRelationOptions, MongoClientOf } from './types.ts'
import { HasManyClient, HasOneClient } from '../orm/relations/clients.ts'
import type { ModelQueryBuilder } from '../orm/model_query_builder.ts'
import { columnNameOf, uniqueKeys } from '../orm/relations/relation.ts'

type MongoRelationType = 'mongoHasOne' | 'mongoHasMany' | 'mongoBelongsTo'

const RELATIONS = Symbol.for('lucid-mongo.relations')

/**
 * Relationship from a Lucid model to a MongoDB model
 */
class MongoRelation {
  localKey!: string
  foreignKey!: string
  #isBooted = false

  constructor(
    readonly name: string,
    readonly model: any,
    readonly related: () => ModelClass,
    readonly type: MongoRelationType,
    readonly options: HybridRelationOptions
  ) {}

  get label() {
    return `${this.model.name}.${this.name}`
  }

  relatedModel(): ModelClass {
    const Model = this.related()
    Model.boot()
    return Model
  }

  boot(): this {
    if (this.#isBooted) {
      return this
    }

    const Model = this.relatedModel()
    const isOwned = this.type === 'mongoBelongsTo'
    const keyFor = (model: { name: string; primaryKey: string }) =>
      string.camelCase(`${model.name}_${model.primaryKey}`)

    this.localKey = isOwned
      ? (this.options.foreignKey ?? keyFor(Model))
      : (this.options.localKey ?? this.model.primaryKey)
    this.foreignKey = isOwned
      ? (this.options.localKey ?? Model.primaryKey)
      : (this.options.foreignKey ?? keyFor(this.model))

    columnNameOf(this.label, Model, this.foreignKey)
    if (!this.model.$hasColumn(this.localKey)) {
      throw new errors.E_INVALID_RELATION([
        this.label,
        `"${this.localKey}" is not defined as a column on "${this.model.name}" model`,
      ])
    }

    this.#isBooted = true
    return this
  }

  extraAttributes() {
    return {}
  }

  newQuery(client?: any, callback?: (query: any) => void): ModelQueryBuilder<any> {
    const query = this.relatedModel().query(client && { client })
    this.options.onQuery?.(query)
    callback?.(query)
    return query
  }

  /**
   * The values are converted by the column, so a string matches an ObjectId
   */
  filterFor(owners: any[]) {
    const { $resolver } = this.relatedModel()
    const keys = uniqueKeys(owners.map((owner) => owner[this.localKey]))
    return {
      [$resolver.field(this.foreignKey)]: {
        $in: keys.map((key) => $resolver.value(this.foreignKey, key)),
      },
    }
  }

  async load(rows: any[], callback?: (query: any) => void) {
    const column = this.relatedModel().$resolver.field(this.foreignKey)
    const models: any[] = await this.newQuery(undefined, callback)
      .$constrain(this.filterFor(rows))
      .$ensureSelected(column)

    const groups = new Map<string, any[]>()
    for (const model of models) {
      const key = String(model[this.foreignKey])
      groups.set(key, [...(groups.get(key) ?? []), model])
    }

    for (const row of rows) {
      const key = row[this.localKey]
      const related = key === null || key === undefined ? [] : (groups.get(String(key)) ?? [])
      row[this.name] = this.type === 'mongoHasMany' ? related : (related[0] ?? null)
    }
  }
}

function relationOf(Model: any, name: string): MongoRelation {
  for (let target = Model; target; target = Object.getPrototypeOf(target)) {
    const relation = Object.hasOwn(target, RELATIONS) && target[RELATIONS].get(name)
    if (relation) {
      return relation.boot()
    }
  }

  throw new errors.E_UNDEFINED_RELATIONSHIP([name, Model.name])
}

function mongoRelation(type: MongoRelationType) {
  return (related: () => ModelClass, options: HybridRelationOptions = {}) =>
    (target: any, name: string) => {
      const Model = target.constructor
      Model.boot()

      if (!Object.hasOwn(Model, RELATIONS)) {
        Object.defineProperty(Model, RELATIONS, { value: new Map() })
      }
      Model[RELATIONS].set(name, new MongoRelation(name, Model, related, type, options))

      /**
       * Lucid serializes the computed properties that have a value, which is the
       * case once the relationship is loaded
       */
      Model.$addComputed(
        name,
        options.serializeAs === undefined ? {} : { serializeAs: options.serializeAs }
      )
    }
}

/**
 * Decorators for the properties of a Lucid model that reference MongoDB models
 */
export const mongoHasOne = mongoRelation('mongoHasOne')
export const mongoHasMany = mongoRelation('mongoHasMany')
export const mongoBelongsTo = mongoRelation('mongoBelongsTo')

/**
 * Loads the MongoDB models related to one or many Lucid models
 */
export async function loadMongo<Row extends object, Name extends keyof Row & string>(
  rows: Row | Row[],
  name: Name,
  callback?: (query: ModelQueryBuilder<any>) => void
): Promise<void> {
  const list = [rows].flat() as Row[]
  if (list.length) {
    await relationOf(list[0].constructor, name).load(list, callback)
  }
}

/**
 * API to query and create the MongoDB models related to a Lucid model
 */
export function relatedMongo<Row extends object, Name extends keyof Row & string>(
  row: Row,
  name: Name
): MongoClientOf<Row[Name]> {
  const relation = relationOf(row.constructor, name)
  if (relation.type === 'mongoBelongsTo') {
    throw new errors.E_INVALID_RELATION([
      relation.label,
      `Assign "${relation.localKey}" and save the model instead`,
    ])
  }

  const Client = relation.type === 'mongoHasMany' ? HasManyClient : HasOneClient
  return new Client(relation as any, row as any, relation.relatedModel().$client()) as any
}
