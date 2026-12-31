import type { ModelClass, RelationMarker } from '../types/model.ts'
import type { HasManyClient, HasOneClient } from '../orm/relations/clients.ts'

/**
 * The part of a Lucid model needed by the package. Lucid is not a dependency, so
 * its types are not imported.
 */
export interface LucidModelLike {
  new (): any
  name: string
  primaryKey: string
  boot(): void
  query(options?: any): any
  create(values: any, options?: any): Promise<any>
  $hasColumn(name: string): boolean
}

interface SqlMarker<Type extends string, Model extends LucidModelLike> extends RelationMarker {
  readonly __opaque_type: Type
  readonly __sqlModel: Model
}

/**
 * Types of the properties of a MongoDB model that reference Lucid models
 */
export type SqlHasOne<Model extends LucidModelLike> = InstanceType<Model> &
  SqlMarker<'sqlHasOne', Model>
export type SqlHasMany<Model extends LucidModelLike> = InstanceType<Model>[] &
  SqlMarker<'sqlHasMany', Model>
export type SqlBelongsTo<Model extends LucidModelLike> = InstanceType<Model> &
  SqlMarker<'sqlBelongsTo', Model>

export interface HybridRelationOptions {
  localKey?: string
  foreignKey?: string
  serializeAs?: string | null

  /**
   * Called for every query of the relationship
   */
  onQuery?: (query: any) => void
}

/**
 * API to manage the MongoDB models related to a Lucid model
 */
export type MongoClientOf<Property> =
  NonNullable<Property> extends (infer Item)[]
    ? HasManyClient<ModelClass & (new () => Item)>
    : HasOneClient<ModelClass & (new () => NonNullable<Property>)>
