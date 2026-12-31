import type { DateTime } from 'luxon'

import type { QueryClient } from '../client/query_client.ts'
import type { BaseModel } from '../orm/base_model.ts'
import type { ModelCore } from '../orm/model_core.ts'
import type { EmbeddedModel } from '../orm/embedded_model.ts'
import type { PaginatorMetaKeys } from '../query/simple_paginator.ts'

export type ModelClass = typeof BaseModel
export type EmbeddedModelClass = typeof EmbeddedModel

export interface NamingStrategy {
  collectionName(model: { name: string }): string
  columnName(model: { name: string }, attribute: string): string
  serializedName(model: { name: string }, attribute: string): string

  /**
   * Attribute that references the primary key of the given model
   */
  foreignKey(model: ModelClass): string
  pivotCollection(model: ModelClass, related: ModelClass): string

  /**
   * Field of the pivot collection
   */
  pivotForeignKey(model: ModelClass): string
  paginationMetaKeys(): PaginatorMetaKeys
}

/**
 * Options accepted by all the column decorators
 */
export interface ColumnOptions {
  /**
   * The primary key is always stored in the "_id" field
   */
  isPrimary?: boolean

  /**
   * Name of the field in the database
   */
  columnName?: string

  /**
   * Name of the serialized property. Use null to hide the attribute
   */
  serializeAs?: string | null
  serialize?: (value: any, attribute: string, model: any) => unknown

  /**
   * Converts the value before it is stored
   */
  prepare?: (value: any, attribute: string, model: any) => unknown

  /**
   * Converts the value fetched from the database
   */
  consume?: (value: any, attribute: string, model: any) => unknown

  /**
   * Value, or function returning a value, used for a missing attribute when the
   * model is created
   */
  default?: unknown
  meta?: Record<string, any>
}

export interface EncryptedColumnOptions extends ColumnOptions {
  /**
   * Allows the column to be used in the conditions that check for equality.
   *
   * With field level encryption, equal values have the same encrypted value,
   * which may be a problem for a column with few distinct values
   */
  equality?: boolean

  /**
   * Use Queryable Encryption. Needs MongoDB 7, and a collection created with
   * encrypted fields
   */
  queryable?: boolean

  /**
   * Contention factor of the field. It must be the one of the collection
   */
  contention?: number

  /**
   * Name of the data key. Defaults to the names of the collection and the field
   */
  keyName?: string
}

export interface DateColumnOptions extends ColumnOptions {
  autoCreate?: boolean
  autoUpdate?: boolean
}

export interface ColumnDefinition extends ColumnOptions {
  isPrimary: boolean
  columnName: string
  serializeAs: string | null
  hasGetter: boolean
  hasSetter: boolean
  meta: Record<string, any>

  /**
   * Converts the values assigned to the attribute, and the ones used to query it
   */
  cast?: (value: any) => unknown

  /**
   * Converts an attribute to the type stored in the database. Used by queries
   * too, unlike "prepare"
   */
  store?: (value: any, attribute: string, model?: ModelCore) => unknown
  autoCreate?: (now: Date) => unknown
  autoUpdate?: (now: Date) => unknown
  isVersion?: boolean

  /**
   * Set when the values are encrypted
   */
  encryption?: { keyName?: string; equality: boolean; queryable: boolean; contention: number }

  /**
   * Set when the column stores embedded documents
   */
  embedded?: { model: () => EmbeddedModelClass; isMany: boolean }
}

export interface ComputedOptions {
  serializeAs?: string | null
  meta?: Record<string, any>
}

export interface ModelOptions {
  client?: QueryClient
  connection?: string
}

export interface ModelAssignOptions extends ModelOptions {
  /**
   * Store the unknown properties in "$extras", instead of throwing an error
   */
  allowExtraProperties?: boolean
}

export type CherryPickFields = string[] | { pick?: string[]; omit?: string[] }

export interface CherryPick {
  fields?: CherryPickFields
  relations?: Record<string, CherryPick>
}

/**
 * Marks the properties that hold a relationship
 */
export interface RelationMarker {
  readonly __opaque_type: string
}

type AttributeInput<Value> = Value extends DateTime
  ? DateTime | Date
  : Value extends EmbeddedModel
    ? Value | Partial<ModelAttributes<Value>>
    : Value extends (infer Item extends EmbeddedModel)[]
      ? (Item | Partial<ModelAttributes<Item>>)[]
      : Value

type AttributeNames<Model extends ModelCore> = {
  [Name in keyof Model]-?: Name extends keyof BaseModel | keyof EmbeddedModel
    ? never
    : NonNullable<Model[Name]> extends RelationMarker | ((...args: any[]) => any)
      ? never
      : Name
}[keyof Model]

/**
 * Attributes of a model, without its relationships and methods
 */
export type ModelAttributes<Model extends ModelCore> = {
  [Name in AttributeNames<Model>]: AttributeInput<Model[Name]>
}

/**
 * Names of the relationships of a model
 */
export type RelationNames<Model> = {
  [Name in keyof Model]-?: NonNullable<Model[Name]> extends RelationMarker ? Name : never
}[keyof Model] &
  string

export type ModelEvent = 'create' | 'update' | 'save' | 'delete' | 'find' | 'fetch' | 'paginate'
