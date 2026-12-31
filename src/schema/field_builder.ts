import type { Document } from 'mongodb'

import type { IndexOptions } from '../types/migration.ts'

export interface IndexDefinition {
  spec: Document
  options: IndexOptions
}

type FieldsCallback = (fields: FieldsBuilder) => void
type ItemsCallback = (items: ItemsBuilder) => void

/**
 * Rules of the validator for one field
 */
export class FieldBuilder {
  #schema: Document
  #nullable = false
  #isRequired = false

  /**
   * Rules of the nested fields, or of the items of an array
   */
  nestedFields?: FieldsBuilder
  items?: FieldBuilder

  constructor(
    readonly path: string,
    schema: Document,
    protected readonly indexes: IndexDefinition[]
  ) {
    this.#schema = schema
  }

  get isRequired(): boolean {
    return this.#isRequired
  }

  #isArray() {
    return this.#schema.bsonType === 'array'
  }

  #set(keyword: string, value: unknown): this {
    this.#schema[keyword] = value
    return this
  }

  required(): this {
    this.#isRequired = true
    return this
  }

  /**
   * Accepts "null" besides the type of the field
   */
  nullable(): this {
    this.#nullable = true
    return this
  }

  /**
   * Smallest number, or smallest number of items for an array
   */
  min(value: number): this {
    return this.#set(this.#isArray() ? 'minItems' : 'minimum', value)
  }

  max(value: number): this {
    return this.#set(this.#isArray() ? 'maxItems' : 'maximum', value)
  }

  minLength(value: number): this {
    return this.#set(this.#isArray() ? 'minItems' : 'minLength', value)
  }

  maxLength(value: number): this {
    return this.#set(this.#isArray() ? 'maxItems' : 'maxLength', value)
  }

  pattern(pattern: string | RegExp): this {
    return this.#set('pattern', typeof pattern === 'string' ? pattern : pattern.source)
  }

  description(description: string): this {
    return this.#set('description', description)
  }

  /**
   * MongoDB indexes a missing field as null, so only one document can miss it.
   * Use the "sparse" or "partial" option for an optional field.
   */
  unique(options: IndexOptions = {}): this {
    return this.index({ ...options, unique: true })
  }

  index(options: IndexOptions = {}): this {
    this.indexes.push({ spec: { [this.path]: 1 }, options })
    return this
  }

  compile(): Document {
    const schema: Document = { ...this.#schema }

    if (this.nestedFields) {
      Object.assign(schema, this.nestedFields.compile())
    }
    if (this.items) {
      schema.items = this.items.compile()
    }

    if (this.#nullable) {
      if (schema.bsonType) {
        schema.bsonType = [schema.bsonType, 'null'].flat()
      }
      if (schema.enum) {
        schema.enum = [...schema.enum, null]
      }
    }

    return schema
  }
}

/**
 * Fields of a document, or of a nested object
 */
export class FieldsBuilder {
  protected fields = new Map<string, FieldBuilder>()
  protected additional?: boolean

  constructor(
    protected readonly prefix: string,
    protected readonly indexes: IndexDefinition[]
  ) {}

  protected add(name: string, schema: Document): FieldBuilder {
    const field = new FieldBuilder(`${this.prefix}${name}`, schema, this.indexes)
    this.fields.set(name, field)
    return field
  }

  string(name: string) {
    return this.add(name, { bsonType: 'string' })
  }

  /**
   * The driver stores the integers of JavaScript as "int" when they fit
   */
  int(name: string) {
    return this.add(name, { bsonType: 'int' })
  }

  long(name: string) {
    return this.add(name, { bsonType: 'long' })
  }

  /**
   * Rejects the whole numbers of JavaScript, which are stored as "int". Use
   * "number" for a field that accepts both
   */
  double(name: string) {
    return this.add(name, { bsonType: 'double' })
  }

  decimal(name: string) {
    return this.add(name, { bsonType: 'decimal' })
  }

  number(name: string) {
    return this.add(name, { bsonType: 'number' })
  }

  boolean(name: string) {
    return this.add(name, { bsonType: 'bool' })
  }

  date(name: string) {
    return this.add(name, { bsonType: 'date' })
  }

  objectId(name: string) {
    return this.add(name, { bsonType: 'objectId' })
  }

  binary(name: string) {
    return this.add(name, { bsonType: 'binData' })
  }

  /**
   * A validator can not check the subtype, so any binary value is accepted
   */
  uuid(name: string) {
    return this.add(name, { bsonType: 'binData' })
  }

  enum(name: string, values: readonly unknown[]) {
    return this.add(name, { enum: [...values] })
  }

  any(name: string) {
    return this.add(name, {})
  }

  array(name: string, items?: ItemsCallback) {
    const field = this.add(name, { bsonType: 'array' })
    if (items) {
      const builder = new ItemsBuilder(field.path, this.indexes)
      items(builder)
      field.items = builder.item
    }
    return field
  }

  object(name: string, callback?: FieldsCallback) {
    const field = this.add(name, { bsonType: 'object' })
    if (callback) {
      field.nestedFields = new FieldsBuilder(`${field.path}.`, this.indexes)
      callback(field.nestedFields)
    }
    return field
  }

  /**
   * Set it to false to reject the fields that are not defined
   */
  additionalProperties(allowed: boolean): this {
    this.additional = allowed
    return this
  }

  compile(): Document {
    const properties: Document = {}
    const required: string[] = []

    for (const [name, field] of this.fields) {
      properties[name] = field.compile()
      if (field.isRequired) {
        required.push(name)
      }
    }

    return {
      ...(this.fields.size && { properties }),
      ...(required.length && { required }),
      ...(this.additional !== undefined && { additionalProperties: this.additional }),
    }
  }
}

/**
 * Rules of the items of an array. Only one type can be given
 */
export class ItemsBuilder {
  item?: FieldBuilder
  readonly #path: string
  readonly #indexes: IndexDefinition[]

  constructor(path: string, indexes: IndexDefinition[]) {
    this.#path = path
    this.#indexes = indexes
  }

  #add(schema: Document): FieldBuilder {
    this.item = new FieldBuilder(this.#path, schema, this.#indexes)
    return this.item
  }

  string() {
    return this.#add({ bsonType: 'string' })
  }

  int() {
    return this.#add({ bsonType: 'int' })
  }

  long() {
    return this.#add({ bsonType: 'long' })
  }

  double() {
    return this.#add({ bsonType: 'double' })
  }

  decimal() {
    return this.#add({ bsonType: 'decimal' })
  }

  number() {
    return this.#add({ bsonType: 'number' })
  }

  boolean() {
    return this.#add({ bsonType: 'bool' })
  }

  date() {
    return this.#add({ bsonType: 'date' })
  }

  objectId() {
    return this.#add({ bsonType: 'objectId' })
  }

  binary() {
    return this.#add({ bsonType: 'binData' })
  }

  uuid() {
    return this.#add({ bsonType: 'binData' })
  }

  enum(values: readonly unknown[]) {
    return this.#add({ enum: [...values] })
  }

  any() {
    return this.#add({})
  }

  array(items?: ItemsCallback) {
    const field = this.#add({ bsonType: 'array' })
    if (items) {
      const builder = new ItemsBuilder(this.#path, this.#indexes)
      items(builder)
      field.items = builder.item
    }
    return field
  }

  object(callback?: FieldsCallback) {
    const field = this.#add({ bsonType: 'object' })
    if (callback) {
      field.nestedFields = new FieldsBuilder(`${this.#path}.`, this.#indexes)
      callback(field.nestedFields)
    }
    return field
  }
}
