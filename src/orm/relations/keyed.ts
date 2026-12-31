import type { Document } from 'mongodb'

import type { BaseModel } from '../base_model.ts'
import type { ModelCore } from '../model_core.ts'
import type { ModelClass } from '../../types/model.ts'
import type { QueryClient } from '../../client/query_client.ts'
import type {
  KeyedRelationOptions,
  MorphOptions,
  ReferManyOptions,
  RelationOptions,
} from '../../types/relations.ts'
import { BelongsToClient, HasManyClient, HasOneClient, ReferManyClient } from './clients.ts'
import { columnNameOf, keyOf, Relation, uniqueKeys, type RelationCallback } from './relation.ts'

/**
 * Relationship where an attribute of a model has the same value as an attribute
 * of the related model.
 */
export abstract class KeyedRelation<
  Options extends RelationOptions = KeyedRelationOptions,
> extends Relation<Options> {
  declare localKey: string
  declare localColumn: string
  declare foreignKey: string
  declare foreignColumn: string

  protected abstract defaultKeys(): { localKey: string; foreignKey: string }

  protected resolveKeys() {
    const { localKey, foreignKey } = this.defaultKeys()
    this.localKey = localKey
    this.localColumn = columnNameOf(this.label, this.model, localKey)
    this.foreignKey = foreignKey
    this.foreignColumn = columnNameOf(this.label, this.relatedModel(), foreignKey)
  }

  /**
   * Extra attributes shared by the related models of an owner
   */
  extraAttributes(): Record<string, unknown> {
    return {}
  }

  /**
   * Same as "extraAttributes", with the names of the database
   */
  protected extraFilter(): Document {
    return {}
  }

  filterFor(owners: ModelCore[]): Document {
    const { $resolver } = this.relatedModel()

    /**
     * The values are converted by the column of the related model, so an id
     * stored as a string finds its document
     */
    const keys = uniqueKeys(owners.map((owner) => (owner as any)[this.localKey])).map((key) =>
      $resolver.value(this.foreignKey, key)
    )
    return { [this.foreignColumn]: { $in: keys }, ...this.extraFilter() }
  }

  async load(owners: ModelCore[], client: QueryClient, callback?: RelationCallback) {
    const filter = this.filterFor(owners)
    if (!filter[this.foreignColumn].$in.length) {
      owners.forEach((owner) => this.assign(owner, []))
      return
    }

    const query = this.newQuery(client, callback)
      .$constrain(filter)
      .$ensureSelected(this.foreignColumn)
    const isLimited = await query.$applyGroupLimit(this.foreignColumn)
    const hasOrder = query.$hasOrder

    const models = await query.exec()

    const groups = new Map<string, BaseModel[]>()
    const positions = new Map<BaseModel, number>()
    for (const [position, model] of models.entries()) {
      /**
       * The foreign key may be a list of ids
       */
      for (const value of uniqueKeys([(model as any)[this.foreignKey]])) {
        const key = keyOf(value)
        groups.set(key, [...(groups.get(key) ?? []), model])
      }
      positions.set(model, position)
    }

    for (const owner of owners) {
      const keys = uniqueKeys([(owner as any)[this.localKey]])
      const related = keys.flatMap((key) => groups.get(keyOf(key)) ?? [])

      /**
       * A list of ids gives its order to the models, unless the query has one
       */
      if (keys.length > 1 && hasOrder) {
        related.sort((left, right) => positions.get(left)! - positions.get(right)!)
      }
      this.assign(owner, isLimited ? related : related.slice(0, query.$groupLimit))
    }
  }

  /**
   * Field used to join the collections. An id stored as a string is converted
   * first, in a temporary field.
   */
  #joinField(as: string): { field: string; before: Document[]; after: Document[] } {
    const local = this.model.$getColumn(this.localKey)
    const foreign = this.relatedModel().$getColumn(this.foreignKey)
    const needsConversion =
      foreign?.meta.type === 'objectId' &&
      local?.meta.type !== 'objectId' &&
      !this.localColumn.includes('.')

    if (!needsConversion) {
      return { field: this.localColumn, before: [], after: [] }
    }

    const field = `${as}_key`
    const input = `$${this.localColumn}`
    return {
      field,
      before: [{ $set: { [field]: { $convert: { input, to: 'objectId', onError: input } } } }],
      after: [{ $unset: field }],
    }
  }

  lookup(as: string, pipeline: Document[]): Document[] {
    const extraFilter = this.extraFilter()
    const { field, before, after } = this.#joinField(as)

    return [
      ...before,
      {
        $lookup: {
          from: this.relatedModel().collection,
          localField: field,
          foreignField: this.foreignColumn,
          pipeline: [
            ...(Object.keys(extraFilter).length ? [{ $match: extraFilter }] : []),
            ...pipeline,
          ],
          as,
        },
      },
      ...after,
    ]
  }
}

export class HasMany extends KeyedRelation {
  override readonly type: 'hasMany' | 'hasOne' = 'hasMany'
  override readonly isMany: boolean = true

  protected defaultKeys() {
    const model = this.model as ModelClass
    return {
      localKey: this.options.localKey ?? model.primaryKey,
      foreignKey: this.options.foreignKey ?? model.namingStrategy.foreignKey(model),
    }
  }

  client(owner: BaseModel, client: QueryClient): HasManyClient<any> | HasOneClient<any> {
    return new HasManyClient(this, owner, client)
  }
}

export class HasOne extends HasMany {
  override readonly type = 'hasOne'
  override readonly isMany = false

  override client(owner: BaseModel, client: QueryClient) {
    return new HasOneClient(this, owner, client)
  }
}

export class BelongsTo extends KeyedRelation {
  readonly type = 'belongsTo'
  readonly isMany = false

  protected defaultKeys() {
    const related = this.relatedModel()
    return {
      localKey: this.options.foreignKey ?? related.namingStrategy.foreignKey(related),
      foreignKey: this.options.localKey ?? related.primaryKey,
    }
  }

  client(owner: BaseModel, client: QueryClient) {
    return new BelongsToClient(this, owner, client)
  }
}

/**
 * The model stores the list of ids of the related models
 */
export class ReferMany extends KeyedRelation<ReferManyOptions> {
  readonly type = 'referMany'
  readonly isMany = true

  protected defaultKeys() {
    return {
      localKey: this.options.localKey,
      foreignKey: this.options.relatedKey ?? this.relatedModel().primaryKey,
    }
  }

  client(owner: BaseModel, client: QueryClient) {
    return new ReferManyClient(this, owner, client)
  }
}

/**
 * The related models may belong to different types of models. They store the
 * type of their owner along with its id.
 */
export class MorphMany extends KeyedRelation<MorphOptions> {
  override readonly type: 'morphMany' | 'morphOne' = 'morphMany'
  override readonly isMany: boolean = true
  declare typeColumn: string

  protected override resolveKeys() {
    super.resolveKeys()
    this.typeColumn = columnNameOf(this.label, this.relatedModel(), `${this.options.name}Type`)
  }

  protected defaultKeys() {
    return {
      localKey: this.options.localKey ?? this.model.primaryKey,
      foreignKey: `${this.options.name}Id`,
    }
  }

  override extraAttributes() {
    return { [`${this.options.name}Type`]: (this.model as ModelClass).$morphType }
  }

  protected override extraFilter() {
    return { [this.typeColumn]: (this.model as ModelClass).$morphType }
  }

  client(owner: BaseModel, client: QueryClient): HasManyClient<any> | HasOneClient<any> {
    return new HasManyClient(this, owner, client)
  }
}

export class MorphOne extends MorphMany {
  override readonly type = 'morphOne'
  override readonly isMany = false

  override client(owner: BaseModel, client: QueryClient) {
    return new HasOneClient(this, owner, client)
  }
}
