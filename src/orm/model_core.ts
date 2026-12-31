/*
 * Follows the design of the base model from @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { Document } from 'mongodb'
import { defineStaticProperty } from '@poppinss/utils'

import * as errors from '../errors.ts'
import { cloneValue, isEqual } from './values.ts'
import { EncryptedValue } from '../encryption/encrypted_value.ts'
import type { FieldResolver } from '../types/query.ts'
import { createNamingStrategy } from './naming_strategy.ts'
import type { Relation } from './relations/relation.ts'
import { rawResolver, toBsonValue } from '../query/filter_builder.ts'
import type {
  CherryPick,
  CherryPickFields,
  ColumnDefinition,
  ComputedOptions,
  NamingStrategy,
} from '../types/model.ts'

type Values = Record<string, any>

/**
 * Reads and writes the attributes, instead of the properties of the instance
 */
const proxyHandler: ProxyHandler<any> = {
  get(target, key, receiver) {
    const Model = target.constructor as typeof ModelCore
    const column = Model.$columns.get(key as string)

    if (column && !column.hasGetter) {
      const value = target.$attributes[key]
      return value === undefined ? Reflect.get(target, key, receiver) : value
    }

    if (Model.$hasRelation(key as string)) {
      return target.$preloaded[key]
    }

    return Reflect.get(target, key, receiver)
  },

  set(target, key, value, receiver) {
    const Model = target.constructor as typeof ModelCore
    const column = Model.$columns.get(key as string)

    if (column && !column.hasSetter) {
      target.$setAttribute(key, value)
      return true
    }

    if (Model.$hasRelation(key as string)) {
      target.$preloaded[key] = value
      return true
    }

    return Reflect.set(target, key, value, receiver)
  },

  /**
   * Class fields are defined on the instance after the constructor is called
   */
  defineProperty(target, key, descriptor) {
    const Model = target.constructor as typeof ModelCore
    const column = Model.$columns.get(key as string)

    if (column && !column.hasSetter) {
      if (descriptor.value !== undefined) {
        target.$setAttribute(key, descriptor.value)
      }
      return true
    }

    return Reflect.defineProperty(target, key, descriptor)
  },
}

/**
 * Attributes and serialization, shared by the models stored in a collection and
 * the ones embedded in another model.
 */
export abstract class ModelCore {
  static namingStrategy: NamingStrategy = createNamingStrategy()
  static booted: boolean
  static primaryKey: string
  static $columns: Map<string, ColumnDefinition>
  static $computed: Map<string, ComputedOptions & { serializeAs: string | null }>
  static $relations: Map<string, Relation>
  static $resolver: FieldResolver

  /**
   * Prepares the class. Called by the decorators and the methods of the model
   */
  static boot() {
    if (Object.hasOwn(this, 'booted') && this.booted) {
      return
    }

    this.booted = true
    defineStaticProperty(this, 'primaryKey', { initialValue: 'id', strategy: 'inherit' })
    defineStaticProperty(this, '$columns', {
      initialValue: new Map(),
      strategy: (columns) => new Map(columns),
    })
    defineStaticProperty(this, '$computed', {
      initialValue: new Map(),
      strategy: (computed) => new Map(computed),
    })
    defineStaticProperty(this, '$relations', {
      initialValue: new Map(),
      strategy: (relations) =>
        new Map([...relations].map(([name, relation]) => [name, relation.cloneFor(this)])),
    })
    this.$resolver = createResolver(this)
  }

  static $addRelation(relation: Relation) {
    this.boot()
    this.$relations.set(relation.name, relation)
  }

  static $hasRelation(name: string): boolean {
    this.boot()
    return this.$relations.has(name)
  }

  /**
   * Returns a relationship that is ready to use
   */
  static $getRelation(name: string): Relation {
    this.boot()
    const relation = this.$relations.get(name)
    if (!relation) {
      throw new errors.E_UNDEFINED_RELATIONSHIP([name, this.name])
    }

    relation.boot()
    return relation
  }

  static $addColumn(name: string, options: Partial<ColumnDefinition> = {}): ColumnDefinition {
    this.boot()
    const descriptor = Object.getOwnPropertyDescriptor(this.prototype, name)
    const isPrimary = options.isPrimary ?? false

    const column: ColumnDefinition = {
      ...options,
      isPrimary,
      columnName: isPrimary
        ? '_id'
        : (options.columnName ?? this.namingStrategy.columnName(this, name)),
      serializeAs:
        options.serializeAs !== undefined
          ? options.serializeAs
          : this.namingStrategy.serializedName(this, name),
      hasGetter: !!descriptor?.get,
      hasSetter: !!descriptor?.set,
      meta: options.meta ?? {},
    }

    if (isPrimary) {
      this.primaryKey = name
    }

    this.$columns.set(name, column)
    return column
  }

  static $addComputed(name: string, options: ComputedOptions = {}) {
    this.boot()
    this.$computed.set(name, {
      ...options,
      serializeAs:
        options.serializeAs !== undefined
          ? options.serializeAs
          : this.namingStrategy.serializedName(this, name),
    })
  }

  static $hasColumn(name: string): boolean {
    this.boot()
    return this.$columns.has(name)
  }

  static $getColumn(name: string): ColumnDefinition | undefined {
    this.boot()
    return this.$columns.get(name)
  }

  /**
   * Name of the attribute stored in the given field
   */
  static $attributeFor(columnName: string): string | undefined {
    this.boot()
    for (const [name, column] of this.$columns) {
      if (column.columnName === columnName) {
        return name
      }
    }
  }

  /**
   * Current values, by attribute name
   */
  $attributes: Values = {}

  /**
   * Copy of the values stored in the database
   */
  $original: Values = {}

  /**
   * Fetched values that are not declared by the model
   */
  $extras: Values = {}
  $preloaded: Record<string, any> = {}

  /**
   * Serialize the "$extras" under the "meta" property, or use a function to
   * return the properties to add
   */
  declare serializeExtras?: boolean | (() => Values)

  constructor() {
    ;(this.constructor as typeof ModelCore).boot()
    return new Proxy(this, proxyHandler)
  }

  $getAttribute(name: string): any {
    return this.$attributes[name]
  }

  $setAttribute(name: string, value: unknown) {
    const column = (this.constructor as typeof ModelCore).$columns.get(name)
    this.$attributes[name] =
      column?.cast && value !== null && value !== undefined ? column.cast(value) : value
  }

  $hydrateOriginals() {
    this.$original = cloneValue(this.$attributes)
  }

  /**
   * Attributes that changed. The value is undefined for the removed ones.
   */
  get $dirty(): Values {
    const names = new Set([...Object.keys(this.$original), ...Object.keys(this.$attributes)])
    const dirty: Values = {}

    for (const name of names) {
      if (!isEqual(this.$original[name], this.$attributes[name])) {
        dirty[name] = this.$attributes[name]
      }
    }

    return dirty
  }

  get $isDirty(): boolean {
    return Object.keys(this.$dirty).length > 0
  }

  isDirty(names?: string | string[]): boolean {
    const dirty = this.$dirty
    return names === undefined
      ? Object.keys(dirty).length > 0
      : [names].flat().some((name) => Object.hasOwn(dirty, name))
  }

  /**
   * Assigns the given values, and keeps the other ones
   */
  merge(values: Values, allowExtraProperties: boolean = false): this {
    const Model = this.constructor as typeof ModelCore

    for (const key of Object.keys(values)) {
      const name = Model.$columns.has(key) ? key : Model.$attributeFor(key)

      if (name) {
        ;(this as any)[name] = values[key]
        continue
      }

      /**
       * Setters and properties declared by the class. The ones of the base
       * classes, like "$attributes", can not be assigned.
       */
      if (!(key in ModelCore.prototype) && !key.startsWith('$') && isAssignable(this, key)) {
        ;(this as any)[key] = values[key]
        continue
      }

      if (!allowExtraProperties) {
        throw new errors.E_INVALID_MODEL([
          `Cannot assign "${key}" to "${Model.name}", since it is not one of its columns`,
        ])
      }
      this.$extras[key] = values[key]
    }

    return this
  }

  /**
   * Replaces all the values, except the primary key
   */
  fill(values: Values, allowExtraProperties: boolean = false): this {
    const { primaryKey } = this.constructor as typeof ModelCore
    const id = this.$attributes[primaryKey]

    this.$attributes = id === undefined ? {} : { [primaryKey]: id }
    return this.merge(values, allowExtraProperties)
  }

  /**
   * Fills the attributes with a document of the database
   */
  $consumeDocument(document: Document) {
    const Model = this.constructor as typeof ModelCore

    for (const key of Object.keys(document)) {
      /**
       * Internal field of Queryable Encryption
       */
      if (key === '__safeContent__') {
        continue
      }

      const name = Model.$attributeFor(key)
      if (!name) {
        this.$extras[key] = document[key]
        continue
      }

      const column = Model.$columns.get(name)!
      const value = document[key]
      this.$attributes[name] = column.consume ? column.consume(value, name, this) : value
    }
  }

  /**
   * Value of an attribute as it is stored in the database
   */
  $prepareAttribute(name: string, value: unknown): unknown {
    const column = (this.constructor as typeof ModelCore).$columns.get(name)!
    if (value === undefined || (value === null && !column.prepare)) {
      return value
    }
    const prepared = column.prepare
      ? column.prepare(value, name, this)
      : column.store
        ? column.store(value, name, this)
        : value
    return encryptValue(this.constructor as typeof ModelCore, column, toBsonValue(prepared))
  }

  /**
   * The document to store in the database
   */
  $toDocument(): Document {
    const Model = this.constructor as typeof ModelCore
    const document: Document = {}

    for (const [name, { columnName }] of Model.$columns) {
      const value = this.$prepareAttribute(name, this.$attributes[name])
      if (value !== undefined) {
        document[columnName] = value
      }
    }

    return document
  }

  /**
   * Items pushed to a list of embedded documents may be plain objects
   */
  $normalizeEmbedded() {
    const Model = this.constructor as typeof ModelCore

    for (const [name, { embedded }] of Model.$columns) {
      if (embedded && this.$attributes[name] !== undefined) {
        this.$setAttribute(name, this.$attributes[name])
      }
    }
  }

  /**
   * Defines the attributes that have a default value
   */
  $applyDefaults() {
    const Model = this.constructor as typeof ModelCore

    for (const [name, column] of Model.$columns) {
      if (this.$attributes[name] === undefined && column.default !== undefined) {
        const value = typeof column.default === 'function' ? column.default() : column.default
        this.$setAttribute(name, cloneValue(value))
      }
    }
  }

  serializeAttributes(fields?: CherryPickFields): Values {
    const Model = this.constructor as typeof ModelCore
    const result: Values = {}

    for (const [name, column] of Model.$columns) {
      if (!column.serializeAs || !isPicked(column.serializeAs, fields)) {
        continue
      }

      const value = (this as any)[name]
      if (value !== undefined) {
        result[column.serializeAs] = column.serialize ? column.serialize(value, name, this) : value
      }
    }

    return result
  }

  serializeComputed(fields?: CherryPickFields): Values {
    const Model = this.constructor as typeof ModelCore
    const result: Values = {}

    for (const [name, { serializeAs }] of Model.$computed) {
      const value = (this as any)[name]
      if (serializeAs && value !== undefined && isPicked(serializeAs, fields)) {
        result[serializeAs] = value
      }
    }

    return result
  }

  serializeRelations(cherryPick?: CherryPick['relations']): Values {
    const Model = this.constructor as typeof ModelCore
    const result: Values = {}

    for (const [name, value] of Object.entries(this.$preloaded)) {
      const serializeAs = Model.$relations.get(name)?.serializeAs
      if (!serializeAs) {
        continue
      }

      const options = cherryPick?.[serializeAs]
      result[serializeAs] = Array.isArray(value)
        ? value.map((model) => model.serialize(options))
        : (value?.serialize(options) ?? null)
    }

    return result
  }

  serialize(cherryPick?: CherryPick): Values {
    const extras =
      typeof this.serializeExtras === 'function'
        ? this.serializeExtras()
        : this.serializeExtras
          ? { meta: this.$extras }
          : {}

    return {
      ...this.serializeAttributes(cherryPick?.fields),
      ...this.serializeRelations(cherryPick?.relations),
      ...this.serializeComputed(cherryPick?.fields),
      ...extras,
    }
  }

  toJSON(): Values {
    return this.serialize()
  }
}

function isAssignable(instance: object, key: string): boolean {
  for (let target = instance; target; target = Object.getPrototypeOf(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)
    if (descriptor) {
      return !!descriptor.set || (!!descriptor.writable && typeof descriptor.value !== 'function')
    }
  }

  return false
}

function isPicked(name: string, fields?: CherryPickFields): boolean {
  if (!fields) {
    return true
  }

  const { pick, omit } = Array.isArray(fields) ? { pick: fields, omit: undefined } : fields
  return !omit?.includes(name) && (!pick || pick.includes(name))
}

/**
 * Splits a path into the column it belongs to, and the rest of the path.
 * Array indexes and positional operators do not change the column.
 */
function resolvePath(Model: typeof ModelCore, path: string) {
  const [first, ...rest] = path.split('.')
  const name = Model.$columns.has(first) ? first : Model.$attributeFor(first)
  const column = name === undefined ? undefined : Model.$columns.get(name)

  const positions: string[] = []
  while (rest.length && /^(\d+|\$.*)$/.test(rest[0])) {
    positions.push(rest.shift()!)
  }

  return { first, column, positions, rest: rest.join('.') }
}

/**
 * Marks the value of an encrypted column. It is encrypted when the operation is
 * executed.
 */
function encryptValue(Model: typeof ModelCore, column: ColumnDefinition, value: unknown): unknown {
  if (!column.encryption || value === null || value === undefined) {
    return value
  }

  const owner = (Model as { collection?: string }).collection ?? Model.name
  return new EncryptedValue(value, {
    ...column.encryption,
    keyName: column.encryption.keyName ?? `${owner}.${column.columnName}`,
  })
}

function createResolver(Model: typeof ModelCore): FieldResolver {
  return {
    field(path) {
      const { first, column, positions, rest } = resolvePath(Model, path)
      const embedded = column?.embedded?.model()
      const nested = rest && embedded ? resolverOf(embedded).field(rest) : rest
      return [column?.columnName ?? first, ...positions, ...(nested ? [nested] : [])].join('.')
    },

    value(path, value) {
      const { column, rest } = resolvePath(Model, path)
      const embedded = column?.embedded?.model()

      if (rest) {
        return embedded ? resolverOf(embedded).value(rest, value) : toBsonValue(value)
      }

      if (value === null || !column) {
        return toBsonValue(value)
      }

      /**
       * A single item may be given for the columns that store a list
       */
      const cast = column.cast ? column.cast(value) : value
      return encryptValue(
        Model,
        column,
        toBsonValue(column.store ? column.store(cast, path) : cast)
      )
    },

    nested(path) {
      const { column, rest } = resolvePath(Model, path)
      const embedded = column?.embedded?.model()
      if (!embedded) {
        return rawResolver
      }
      return rest ? resolverOf(embedded).nested(rest) : resolverOf(embedded)
    },
  }
}

function resolverOf(Model: typeof ModelCore): FieldResolver {
  Model.boot()
  return Model.$resolver
}
