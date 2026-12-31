import type { ModelClass, RelationMarker } from './model.ts'
import type { LucidModelLike } from '../hybrid/types.ts'
import type { SqlRelationClient } from '../hybrid/sql_relation.ts'
import type { ModelQueryBuilder } from '../orm/model_query_builder.ts'
import type {
  BelongsToClient,
  HasManyClient,
  HasManyThroughClient,
  HasOneClient,
  ManyToManyClient,
  MorphToClient,
  ReferManyClient,
} from '../orm/relations/clients.ts'

export type RelationType =
  | 'hasOne'
  | 'hasMany'
  | 'belongsTo'
  | 'hasManyThrough'
  | 'manyToMany'
  | 'referMany'
  | 'morphOne'
  | 'morphMany'
  | 'morphTo'

interface Marker<Type extends RelationType, Model extends ModelClass> extends RelationMarker {
  readonly __opaque_type: Type
  readonly __model: Model
}

/**
 * Types of the properties decorated as relationships
 */
export type HasOne<Model extends ModelClass> = InstanceType<Model> & Marker<'hasOne', Model>
export type HasMany<Model extends ModelClass> = InstanceType<Model>[] & Marker<'hasMany', Model>
export type BelongsTo<Model extends ModelClass> = InstanceType<Model> & Marker<'belongsTo', Model>
export type HasManyThrough<Model extends ModelClass> = InstanceType<Model>[] &
  Marker<'hasManyThrough', Model>
export type ManyToMany<Model extends ModelClass> = InstanceType<Model>[] &
  Marker<'manyToMany', Model>
export type ReferMany<Model extends ModelClass> = InstanceType<Model>[] & Marker<'referMany', Model>
export type MorphOne<Model extends ModelClass> = InstanceType<Model> & Marker<'morphOne', Model>
export type MorphMany<Model extends ModelClass> = InstanceType<Model>[] & Marker<'morphMany', Model>
export type MorphTo<Model extends ModelClass> = InstanceType<Model> & Marker<'morphTo', Model>

/**
 * Model of a relationship property
 */
export type RelatedModel<Property> =
  NonNullable<Property> extends { __model: infer Model extends ModelClass } ? Model : never

export type RelatedQuery<Property> =
  NonNullable<Property> extends { __sqlModel: infer Model extends LucidModelLike }
    ? ReturnType<Model['query']>
    : ModelQueryBuilder<RelatedModel<Property>>

/**
 * Object returned by the "related" method of a model
 */
export type RelationClient<Property> =
  NonNullable<Property> extends { __sqlModel: LucidModelLike }
    ? SqlRelationClient
    : MongoRelationClient<Property>

type MongoRelationClient<Property> =
  NonNullable<Property> extends {
    __opaque_type: infer Type extends RelationType
    __model: infer Model extends ModelClass
  }
    ? {
        hasOne: HasOneClient<Model>
        hasMany: HasManyClient<Model>
        belongsTo: BelongsToClient<Model>
        hasManyThrough: HasManyThroughClient<Model>
        manyToMany: ManyToManyClient<Model>
        referMany: ReferManyClient<Model>
        morphOne: HasOneClient<Model>
        morphMany: HasManyClient<Model>
        morphTo: MorphToClient<Model>
      }[Type]
    : never

/**
 * Options shared by the relationships
 */
export interface RelationOptions {
  serializeAs?: string | null
  meta?: Record<string, any>

  /**
   * Called for every query of the relationship
   */
  onQuery?: (query: ModelQueryBuilder<any>) => void
}

export interface KeyedRelationOptions extends RelationOptions {
  /**
   * Attribute of the model that defines the relationship
   */
  localKey?: string

  /**
   * Attribute that references the other model
   */
  foreignKey?: string
}

export interface ReferManyOptions extends RelationOptions {
  /**
   * Attribute that stores the list of ids
   */
  localKey: string

  /**
   * Attribute of the related model. Defaults to its primary key
   */
  relatedKey?: string
}

export interface HasManyThroughOptions extends RelationOptions {
  localKey?: string

  /**
   * Attribute of the intermediate model that references this one
   */
  foreignKey?: string

  /**
   * Attribute of the intermediate model referenced by the related one
   */
  throughLocalKey?: string

  /**
   * Attribute of the related model that references the intermediate one
   */
  throughForeignKey?: string
}

export interface ManyToManyOptions extends RelationOptions {
  localKey?: string
  relatedKey?: string

  /**
   * Collection and fields that store the links
   */
  pivotCollection?: string
  pivotForeignKey?: string
  pivotRelatedForeignKey?: string

  /**
   * Fields of the pivot collection added to the "$extras" of the related models
   */
  pivotColumns?: string[]
  pivotTimestamps?: boolean | { createdAt?: string | false; updatedAt?: string | false }
}

export interface MorphOptions extends RelationOptions {
  /**
   * Prefix of the attributes that store the type and the id of the owner. The
   * name "commentable" uses "commentableType" and "commentableId".
   */
  name: string
  localKey?: string
}

export interface MorphToOptions extends RelationOptions {
  /**
   * Defaults to the name of the property
   */
  name?: string
}
