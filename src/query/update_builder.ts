import type { Document } from 'mongodb'

import * as errors from '../errors.ts'
import type { FieldResolver } from '../types/query.ts'
import { FilterBuilder, isPlainObject, rawResolver } from './filter_builder.ts'

type Values = Record<string, unknown>
type Numbers = Record<string, number>

/**
 * Fluent API to build a MongoDB update. The operators are applied atomically.
 */
export class UpdateBuilder {
  #resolver: FieldResolver
  #update: Document = {}
  #arrayFilters: Document[] = []

  constructor(resolver: FieldResolver = rawResolver) {
    this.#resolver = resolver
  }

  #add(operator: string, field: string, value: unknown): this {
    if (typeof field !== 'string' || field === '' || field.startsWith('$')) {
      throw new errors.E_INVALID_MONGO_QUERY([`"${String(field)}" is not a valid field name`])
    }

    this.#update[operator] ??= {}
    this.#update[operator][this.#resolver.field(field)] = value
    return this
  }

  #addAll(operator: string, field: string | Values, value: unknown): this {
    const values = typeof field === 'string' ? { [field]: value } : field

    for (const key of Object.keys(values)) {
      if (values[key] === undefined) {
        throw new errors.E_INVALID_MONGO_QUERY([`The value of "${key}" is undefined`])
      }
      this.#add(operator, key, this.#resolver.value(key, values[key]))
    }

    return this
  }

  set(field: string, value: unknown): this
  set(values: Values): this
  set(field: string | Values, value?: unknown): this {
    return this.#addAll('$set', field, value)
  }

  /**
   * Values used only when an upsert creates the document
   */
  setOnInsert(field: string, value: unknown): this
  setOnInsert(values: Values): this
  setOnInsert(field: string | Values, value?: unknown): this {
    return this.#addAll('$setOnInsert', field, value)
  }

  unset(...fields: string[]): this {
    fields.forEach((field) => this.#add('$unset', field, ''))
    return this
  }

  increment(field: string, by?: number): this
  increment(values: Numbers): this
  increment(field: string | Numbers, by: number = 1): this {
    return this.#addAll('$inc', field, by)
  }

  decrement(field: string, by?: number): this
  decrement(values: Numbers): this
  decrement(field: string | Numbers, by: number = 1): this {
    const values = typeof field === 'string' ? { [field]: by } : field
    return this.#addAll(
      '$inc',
      Object.fromEntries(Object.entries(values).map(([key, amount]) => [key, -amount])),
      undefined
    )
  }

  multiply(field: string, by: number): this {
    return this.#addAll('$mul', field, by)
  }

  /**
   * Updates the field when the value is lower than the current one
   */
  min(field: string, value: unknown): this {
    return this.#addAll('$min', field, value)
  }

  /**
   * Updates the field when the value is greater than the current one
   */
  max(field: string, value: unknown): this {
    return this.#addAll('$max', field, value)
  }

  rename(field: string, newName: string): this {
    return this.#add('$rename', field, this.#resolver.field(newName))
  }

  /**
   * Uses the clock of the server
   */
  currentDate(field: string, type: 'date' | 'timestamp' = 'date'): this {
    return this.#add('$currentDate', field, { $type: type })
  }

  bit(field: string, operation: 'and' | 'or' | 'xor', value: number): this {
    return this.#add('$bit', field, { [operation]: value })
  }

  push(field: string, value: unknown): this {
    return this.pushMany(field, [value])
  }

  /**
   * Pushes many items. The modifiers insert them at a position, sort the array
   * and limit its size.
   */
  pushMany(
    field: string,
    values: readonly unknown[],
    modifiers: { position?: number; slice?: number; sort?: 1 | -1 | Record<string, 1 | -1> } = {}
  ): this {
    return this.#add('$push', field, {
      $each: values.map((value) => this.#resolver.value(field, value)),
      ...(modifiers.position !== undefined && { $position: modifiers.position }),
      ...(modifiers.slice !== undefined && { $slice: modifiers.slice }),
      ...(modifiers.sort !== undefined && { $sort: modifiers.sort }),
    })
  }

  /**
   * Adds the value unless the array contains it
   */
  addToSet(field: string, value: unknown): this {
    return this.addManyToSet(field, [value])
  }

  addManyToSet(field: string, values: readonly unknown[]): this {
    return this.#add('$addToSet', field, {
      $each: values.map((value) => this.#resolver.value(field, value)),
    })
  }

  /**
   * Removes the first or the last item of an array
   */
  pop(field: string, side: 'first' | 'last' = 'last'): this {
    return this.#add('$pop', field, side === 'first' ? -1 : 1)
  }

  /**
   * Removes the items equal to the value, or the items that match the
   * conditions of the callback.
   */
  pull(field: string, callback: (query: FilterBuilder) => void): this
  pull(field: string, value: unknown): this
  pull(field: string, value: unknown): this {
    if (typeof value !== 'function') {
      return this.pullMany(field, [value])
    }

    const builder = new FilterBuilder(this.#resolver.nested(field))
    value(builder)
    return this.#add('$pull', field, builder.toFilter())
  }

  pullMany(field: string, values: readonly unknown[]): this {
    return this.#add(
      '$pullAll',
      field,
      values.map((value) => this.#resolver.value(field, value))
    )
  }

  /**
   * Filters for the "$[identifier]" placeholders used in field names
   */
  arrayFilters(filters: Document[]): this {
    this.#arrayFilters.push(...filters)
    return this
  }

  /**
   * Merges a MongoDB update as it is. Never give it unvalidated user input.
   */
  raw(update: Document): this {
    for (const operator of Object.keys(update)) {
      if (!operator.startsWith('$') || !isPlainObject(update[operator])) {
        throw new errors.E_INVALID_MONGO_QUERY([`"${operator}" is not an update operator`])
      }
      this.#update[operator] = { ...this.#update[operator], ...update[operator] }
    }

    return this
  }

  get isEmpty() {
    return Object.keys(this.#update).length === 0
  }

  toUpdate(): { update: Document; arrayFilters?: Document[] } {
    if (this.isEmpty) {
      throw new errors.E_INVALID_MONGO_QUERY(['The update is empty'])
    }

    return {
      update: this.#update,
      ...(this.#arrayFilters.length && { arrayFilters: this.#arrayFilters }),
    }
  }
}
