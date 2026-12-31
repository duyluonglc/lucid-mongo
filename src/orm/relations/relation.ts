import type { Document } from 'mongodb'

import * as errors from '../../errors.ts'
import type { BaseModel } from '../base_model.ts'
import type { ModelCore } from '../model_core.ts'
import type { ModelClass } from '../../types/model.ts'
import type { QueryClient } from '../../client/query_client.ts'
import type { ModelQueryBuilder } from '../model_query_builder.ts'
import type { RelationOptions, RelationType } from '../../types/relations.ts'

export type RelationCallback = (query: ModelQueryBuilder<any>) => void

/**
 * Identifies a key, so that it can be used in a Map. An ObjectId stored as a
 * string is the same key.
 */
export function keyOf(value: any): string {
  if (typeof value === 'string' && /^[a-f\d]{24}$/i.test(value)) {
    return `ObjectId:${value.toLowerCase()}`
  }
  return value?._bsontype ? `${value._bsontype}:${value}` : `${typeof value}:${value}`
}

/**
 * Lists the keys once, without the missing ones
 */
export function uniqueKeys(values: unknown[]): unknown[] {
  const keys = new Map<string, unknown>()
  for (const value of values.flat()) {
    if (value !== null && value !== undefined) {
      keys.set(keyOf(value), value)
    }
  }

  return [...keys.values()]
}

export function columnNameOf(relation: string, Model: typeof ModelCore, attribute: string): string {
  const column = Model.$getColumn(attribute)
  if (!column) {
    throw new errors.E_INVALID_RELATION([
      relation,
      `"${attribute}" is not defined as a column on "${Model.name}" model`,
    ])
  }

  return column.columnName
}

/**
 * Base class of the relationships
 */
export abstract class Relation<Options extends RelationOptions = RelationOptions> {
  abstract readonly type: RelationType

  /**
   * True when the property holds a list
   */
  abstract readonly isMany: boolean

  readonly serializeAs: string | null
  #isBooted = false

  constructor(
    readonly name: string,
    readonly model: typeof ModelCore,
    protected readonly related: () => any,
    readonly options: Options
  ) {
    this.serializeAs = options.serializeAs !== undefined ? options.serializeAs : name
  }

  get label(): string {
    return `${this.model.name}.${this.name}`
  }

  relatedModel(): ModelClass {
    const Model = this.related()
    if (!Model) {
      throw new errors.E_INVALID_RELATION([
        this.label,
        'The related model is undefined. Make sure the function returns a model',
      ])
    }

    Model.boot()
    return Model
  }

  /**
   * Copy of the relationship for a model that extends the current one
   */
  cloneFor(model: typeof ModelCore): Relation {
    return new (this.constructor as any)(this.name, model, this.related, this.options)
  }

  /**
   * Resolves the keys. It is called at first use, when all the models have been
   * imported.
   */
  boot() {
    if (!this.#isBooted) {
      this.resolveKeys()
      this.#isBooted = true
    }
  }

  protected abstract resolveKeys(): void

  /**
   * Query for the related model
   */
  newQuery(client: QueryClient, callback?: RelationCallback): ModelQueryBuilder<any> {
    const query = this.relatedModel().query({ client })
    this.options.onQuery?.(query)
    callback?.(query)
    return query
  }

  /**
   * Fetches the related models and assigns them to their owners
   */
  abstract load(
    owners: ModelCore[],
    client: QueryClient,
    callback?: RelationCallback
  ): Promise<void>

  /**
   * Stages that add the related documents to the field "as"
   */
  abstract lookup(as: string, pipeline: Document[]): Document[]

  /**
   * API to manage the related models of an instance
   */
  abstract client(owner: BaseModel, client: QueryClient): unknown

  protected assign(owner: ModelCore, models: BaseModel[]) {
    owner.$preloaded[this.name] = this.isMany ? models : (models[0] ?? null)
  }
}
