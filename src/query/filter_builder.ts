import type { Document } from 'mongodb'
import Macroable from '@poppinss/macroable'

import * as errors from '../errors.ts'
import { EncryptedValue } from '../encryption/encrypted_value.ts'
import type {
  ColumnOperator,
  FieldResolver,
  Geometry,
  Position,
  WhereOperator,
} from '../types/query.ts'

type Boolean = 'and' | 'or'
type Clause = { boolean: Boolean; filter: Document; usesLookup: boolean }
type Bits = number | number[]

const COMPARISON_OPERATORS: Record<string, string> = {
  '=': '$eq',
  '!=': '$ne',
  '<>': '$ne',
  '>': '$gt',
  '>=': '$gte',
  '<': '$lt',
  '<=': '$lte',
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

/**
 * Native date of the date libraries: luxon has "toJSDate", while moment and dayjs
 * have "toDate"
 */
export function toNativeDate(value: any): Date | undefined {
  const convert = value?.toJSDate ?? value?.toDate
  const date = typeof convert === 'function' ? convert.call(value) : undefined
  return date instanceof Date ? date : undefined
}

/**
 * Converts the dates to native ones, since the driver would store them as regular
 * objects.
 */
export function toBsonValue(value: any): unknown {
  const date = toNativeDate(value)
  if (date) {
    return date
  }

  if (Array.isArray(value)) {
    return value.map(toBsonValue)
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toBsonValue(item)]))
  }

  return value
}

/**
 * Resolver used when there is no model
 */
export const rawResolver: FieldResolver = {
  field: (path) => path,
  value: (_, value) => toBsonValue(value),
  nested: () => rawResolver,
}

/**
 * Converts a SQL "like" pattern to a regular expression
 */
export function likeToRegex(pattern: string, caseInsensitive: boolean): RegExp {
  let source = ''

  for (let index = 0; index < pattern.length; index++) {
    let char = pattern[index]
    if (char === '%') {
      source += '[\\s\\S]*'
      continue
    }

    if (char === '_') {
      source += '[\\s\\S]'
      continue
    }

    if (char === '\\' && index + 1 < pattern.length) {
      char = pattern[++index]
    }

    source += char.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
  }

  /**
   * An expression that ends with the prefix can use an index efficiently
   */
  source = `^${source}$`.replace(/(\[\\s\\S\]\*)+\$$/, '')
  return new RegExp(source, caseInsensitive ? 'i' : '')
}

/**
 * Joins filters with an implicit "and" when possible
 */
export function mergeFilters(filters: Document[]): Document {
  const relevant = filters.filter((filter) => Object.keys(filter).length > 0)
  const merged: Document = {}

  for (const filter of relevant) {
    for (const key of Object.keys(filter)) {
      if (Object.hasOwn(merged, key)) {
        return { $and: relevant }
      }
      merged[key] = filter[key]
    }
  }

  return merged
}

const VALUE_OPERATORS = ['$eq', '$ne', '$gt', '$gte', '$lt', '$lte']
const LIST_OPERATORS = ['$in', '$nin', '$all']

function isOperators(value: unknown): value is Document {
  const keys = isPlainObject(value) ? Object.keys(value) : []
  return keys.length > 0 && keys.every((key) => key.startsWith('$'))
}

/**
 * Converts the operators applied to a field
 */
function convertOperators(path: string, operators: Document, resolver: FieldResolver): Document {
  const convert = (value: unknown) => resolver.value(path, value)

  return Object.fromEntries(
    Object.entries(operators).map(([operator, value]) => {
      if (LIST_OPERATORS.includes(operator) && Array.isArray(value)) {
        return [operator, value.map(convert)]
      }
      if (VALUE_OPERATORS.includes(operator)) {
        return [operator, convert(value)]
      }
      if (operator === '$not' && isOperators(value)) {
        return [operator, convertOperators(path, value, resolver)]
      }
      if (operator === '$elemMatch') {
        return [
          operator,
          isOperators(value)
            ? convertOperators(path, value, resolver)
            : convertFilter(value, resolver.nested(path)),
        ]
      }
      return [operator, value]
    })
  )
}

/**
 * Converts the names and the values of a MongoDB filter
 */
function convertFilter(filter: Document, resolver: FieldResolver): Document {
  return Object.fromEntries(
    Object.entries(filter).map(([key, value]) => {
      if (['$and', '$or', '$nor'].includes(key) && Array.isArray(value)) {
        return [key, value.map((item) => convertFilter(item, resolver))]
      }
      if (key.startsWith('$')) {
        return [key, value]
      }
      if (value === undefined) {
        throw new errors.E_INVALID_MONGO_QUERY([`The value of "${key}" is undefined`])
      }

      return [
        resolver.field(key),
        isOperators(value)
          ? convertOperators(key, value, resolver)
          : value instanceof RegExp
            ? value
            : resolver.value(key, value),
      ]
    })
  )
}

/**
 * Fluent API to build a MongoDB filter.
 *
 * Values are always handled as data. An object like `{ $ne: null }`, which may
 * come from the body of a request, is compared and not executed. Operators
 * written as objects are accepted by "whereRaw" only.
 */
export class FilterBuilder extends Macroable {
  protected clauses: Clause[] = []
  protected resolver: FieldResolver

  constructor(resolver: FieldResolver = rawResolver) {
    super()
    this.resolver = resolver
  }

  /**
   * Builder given to the callbacks
   */
  protected newChild(resolver: FieldResolver = this.resolver): FilterBuilder {
    return new FilterBuilder(resolver)
  }

  protected get usesLookup() {
    return this.clauses.some((clause) => clause.usesLookup)
  }

  protected resolveField(field: unknown): string {
    if (typeof field !== 'string' || field === '' || field.startsWith('$')) {
      throw new errors.E_INVALID_MONGO_QUERY([`"${String(field)}" is not a valid field name`])
    }

    return this.resolver.field(field)
  }

  protected resolveValue(field: string, value: unknown): unknown {
    if (value === undefined) {
      throw new errors.E_INVALID_MONGO_QUERY([`The value of "${field}" is undefined`])
    }

    return this.resolver.value(field, value)
  }

  protected resolveList(field: string, values: unknown): unknown[] {
    if (!Array.isArray(values)) {
      throw new errors.E_INVALID_MONGO_QUERY([`Expected an array of values for "${field}"`])
    }

    return values.map((value) => this.resolveValue(field, value))
  }

  protected addClause(boolean: Boolean, filter: Document, negate = false, usesLookup = false) {
    if (Object.keys(filter).length) {
      this.clauses.push({ boolean, filter: negate ? { $nor: [filter] } : filter, usesLookup })
    }

    return this
  }

  /**
   * Adds conditions to a single field
   */
  protected addCondition(boolean: Boolean, field: string, condition: Document, negate = false) {
    return this.addClause(boolean, {
      [this.resolveField(field)]: negate ? { $not: condition } : condition,
    })
  }

  /**
   * Shared implementation of the "where" methods
   */
  #where(boolean: Boolean, negate: boolean, args: unknown[]): this {
    const [key] = args

    if (typeof key === 'function') {
      const child = this.newChild()
      key(child)
      return this.addClause(boolean, child.toFilter(), negate, child.usesLookup)
    }

    if (isPlainObject(key)) {
      const filters = Object.keys(key).map((field) => this.#compare(field, '=', key[field], false))
      return this.addClause(boolean, mergeFilters(filters), negate)
    }

    const field = key as string
    const [operator, value] = args.length > 2 ? [args[1], args[2]] : ['=', args[1]]
    return this.addClause(boolean, this.#compare(field, operator, value, negate))
  }

  #compare(field: string, operator: unknown, value: unknown, negate: boolean): Document {
    const path = this.resolveField(field)
    const name = String(operator).toLowerCase()

    switch (name) {
      case 'in':
      case 'not in': {
        const values = this.resolveList(field, value)
        return { [path]: { [(name === 'in') === negate ? '$nin' : '$in']: values } }
      }
      case 'between':
      case 'not between': {
        const [from, to] = this.#range(field, value)
        const range = { $gte: from, $lte: to }
        return { [path]: (name === 'between') === negate ? { $not: range } : range }
      }
      case 'like':
      case 'ilike':
      case 'not like':
      case 'not ilike': {
        if (typeof value !== 'string') {
          throw new errors.E_INVALID_MONGO_QUERY([`Expected a string pattern for "${field}"`])
        }

        if (this.resolver.value(field, value) instanceof EncryptedValue) {
          throw new errors.E_INVALID_MONGO_QUERY([
            `The encrypted field "${field}" only supports equality, not "${name}"`,
          ])
        }

        const regex = likeToRegex(value, name.endsWith('ilike'))
        return { [path]: name.startsWith('not') === negate ? regex : { $not: regex } }
      }
    }

    if (!Object.hasOwn(COMPARISON_OPERATORS, name)) {
      throw new errors.E_INVALID_MONGO_QUERY([
        `Unknown operator "${name}". Use "whereRaw" for the operators of MongoDB`,
      ])
    }

    const comparison = COMPARISON_OPERATORS[name]
    const resolved = this.resolveValue(field, value)

    if (comparison === '$eq' || comparison === '$ne') {
      if ((comparison === '$ne') !== negate) {
        return { [path]: { $ne: resolved } }
      }

      const isLiteral = isPlainObject(resolved) || resolved instanceof RegExp
      return { [path]: isLiteral ? { $eq: resolved } : resolved }
    }

    const condition = { [comparison]: resolved }
    return { [path]: negate ? { $not: condition } : condition }
  }

  #range(field: string, value: unknown): unknown[] {
    const values = this.resolveList(field, value)
    if (values.length !== 2) {
      throw new errors.E_INVALID_MONGO_QUERY([`Expected two values for the range of "${field}"`])
    }

    return values
  }

  #whereColumn(boolean: Boolean, negate: boolean, args: string[]): this {
    const [left, operator, right] = args.length > 2 ? args : [args[0], '=', args[1]]
    if (!Object.hasOwn(COMPARISON_OPERATORS, operator)) {
      throw new errors.E_INVALID_MONGO_QUERY([`Unknown operator "${operator}"`])
    }

    const expression = {
      [COMPARISON_OPERATORS[operator]]: [
        `$${this.resolveField(left)}`,
        `$${this.resolveField(right)}`,
      ],
    }

    return this.addClause(boolean, { $expr: negate ? { $not: [expression] } : expression })
  }

  /**
   * Add a condition. An object is a list of equality checks.
   */
  where(callback: (query: this) => void): this
  where(conditions: Record<string, unknown>): this
  where(field: string, value: unknown): this
  where(field: string, operator: WhereOperator, value: unknown): this
  where(...args: any[]): this {
    return this.#where('and', false, args)
  }

  andWhere(callback: (query: this) => void): this
  andWhere(conditions: Record<string, unknown>): this
  andWhere(field: string, value: unknown): this
  andWhere(field: string, operator: WhereOperator, value: unknown): this
  andWhere(...args: any[]): this {
    return this.#where('and', false, args)
  }

  orWhere(callback: (query: this) => void): this
  orWhere(conditions: Record<string, unknown>): this
  orWhere(field: string, value: unknown): this
  orWhere(field: string, operator: WhereOperator, value: unknown): this
  orWhere(...args: any[]): this {
    return this.#where('or', false, args)
  }

  /**
   * Negates the conditions. Unlike SQL, documents without the field match too.
   */
  whereNot(callback: (query: this) => void): this
  whereNot(conditions: Record<string, unknown>): this
  whereNot(field: string, value: unknown): this
  whereNot(field: string, operator: WhereOperator, value: unknown): this
  whereNot(...args: any[]): this {
    return this.#where('and', true, args)
  }

  andWhereNot(callback: (query: this) => void): this
  andWhereNot(conditions: Record<string, unknown>): this
  andWhereNot(field: string, value: unknown): this
  andWhereNot(field: string, operator: WhereOperator, value: unknown): this
  andWhereNot(...args: any[]): this {
    return this.#where('and', true, args)
  }

  orWhereNot(callback: (query: this) => void): this
  orWhereNot(conditions: Record<string, unknown>): this
  orWhereNot(field: string, value: unknown): this
  orWhereNot(field: string, operator: WhereOperator, value: unknown): this
  orWhereNot(...args: any[]): this {
    return this.#where('or', true, args)
  }

  whereIn(field: string, values: readonly unknown[]): this {
    return this.#where('and', false, [field, 'in', values])
  }

  andWhereIn(field: string, values: readonly unknown[]): this {
    return this.whereIn(field, values)
  }

  orWhereIn(field: string, values: readonly unknown[]): this {
    return this.#where('or', false, [field, 'in', values])
  }

  whereNotIn(field: string, values: readonly unknown[]): this {
    return this.#where('and', false, [field, 'not in', values])
  }

  andWhereNotIn(field: string, values: readonly unknown[]): this {
    return this.whereNotIn(field, values)
  }

  orWhereNotIn(field: string, values: readonly unknown[]): this {
    return this.#where('or', false, [field, 'not in', values])
  }

  /**
   * Matches null values and documents without the field
   */
  whereNull(field: string): this {
    return this.#where('and', false, [field, null])
  }

  andWhereNull(field: string): this {
    return this.whereNull(field)
  }

  orWhereNull(field: string): this {
    return this.#where('or', false, [field, null])
  }

  whereNotNull(field: string): this {
    return this.#where('and', true, [field, null])
  }

  andWhereNotNull(field: string): this {
    return this.whereNotNull(field)
  }

  orWhereNotNull(field: string): this {
    return this.#where('or', true, [field, null])
  }

  whereBetween(field: string, range: readonly [unknown, unknown]): this {
    return this.#where('and', false, [field, 'between', range])
  }

  andWhereBetween(field: string, range: readonly [unknown, unknown]): this {
    return this.whereBetween(field, range)
  }

  orWhereBetween(field: string, range: readonly [unknown, unknown]): this {
    return this.#where('or', false, [field, 'between', range])
  }

  whereNotBetween(field: string, range: readonly [unknown, unknown]): this {
    return this.#where('and', false, [field, 'not between', range])
  }

  andWhereNotBetween(field: string, range: readonly [unknown, unknown]): this {
    return this.whereNotBetween(field, range)
  }

  orWhereNotBetween(field: string, range: readonly [unknown, unknown]): this {
    return this.#where('or', false, [field, 'not between', range])
  }

  /**
   * Matches a SQL pattern, where "%" is any text and "_" is any character
   */
  whereLike(field: string, pattern: string): this {
    return this.#where('and', false, [field, 'like', pattern])
  }

  andWhereLike(field: string, pattern: string): this {
    return this.whereLike(field, pattern)
  }

  orWhereLike(field: string, pattern: string): this {
    return this.#where('or', false, [field, 'like', pattern])
  }

  /**
   * Case insensitive version of "whereLike". It can not use an index
   * efficiently. Prefer a collation for exact matches.
   */
  whereILike(field: string, pattern: string): this {
    return this.#where('and', false, [field, 'ilike', pattern])
  }

  andWhereILike(field: string, pattern: string): this {
    return this.whereILike(field, pattern)
  }

  orWhereILike(field: string, pattern: string): this {
    return this.#where('or', false, [field, 'ilike', pattern])
  }

  /**
   * Compares two fields of the same document
   */
  whereColumn(field: string, otherField: string): this
  whereColumn(field: string, operator: ColumnOperator, otherField: string): this
  whereColumn(...args: string[]): this {
    return this.#whereColumn('and', false, args)
  }

  andWhereColumn(field: string, otherField: string): this
  andWhereColumn(field: string, operator: ColumnOperator, otherField: string): this
  andWhereColumn(...args: string[]): this {
    return this.#whereColumn('and', false, args)
  }

  orWhereColumn(field: string, otherField: string): this
  orWhereColumn(field: string, operator: ColumnOperator, otherField: string): this
  orWhereColumn(...args: string[]): this {
    return this.#whereColumn('or', false, args)
  }

  whereNotColumn(field: string, otherField: string): this
  whereNotColumn(field: string, operator: ColumnOperator, otherField: string): this
  whereNotColumn(...args: string[]): this {
    return this.#whereColumn('and', true, args)
  }

  /**
   * Adds a MongoDB filter as it is. Field names are the ones of the database.
   * Never give it unvalidated user input.
   */
  whereRaw(filter: Document): this {
    return this.addClause('and', filter)
  }

  andWhereRaw(filter: Document): this {
    return this.whereRaw(filter)
  }

  orWhereRaw(filter: Document): this {
    return this.addClause('or', filter)
  }

  /**
   * Adds a MongoDB filter that uses the names of the model. Its values are
   * converted like the ones of "where", so a string matches an ObjectId.
   *
   * The operators are executed. Never give it unvalidated user input.
   */
  whereFilter(filter: Document): this {
    return this.addClause('and', convertFilter(filter, this.resolver))
  }

  andWhereFilter(filter: Document): this {
    return this.whereFilter(filter)
  }

  orWhereFilter(filter: Document): this {
    return this.addClause('or', convertFilter(filter, this.resolver))
  }

  /**
   * Adds an aggregation expression. Never give it unvalidated user input.
   */
  whereExpr(expression: Document): this {
    return this.addClause('and', { $expr: expression })
  }

  whereFieldExists(field: string): this {
    return this.addCondition('and', field, { $exists: true })
  }

  whereFieldMissing(field: string): this {
    return this.addCondition('and', field, { $exists: false })
  }

  /**
   * Matches the BSON type of a field, given by alias or number
   */
  whereType(field: string, type: string | number | (string | number)[]): this {
    return this.addCondition('and', field, { $type: type })
  }

  whereMod(field: string, divisor: number, remainder: number): this {
    return this.addCondition('and', field, { $mod: [divisor, remainder] })
  }

  whereRegex(field: string, regex: RegExp): this {
    return this.addCondition('and', field, { $regex: regex })
  }

  /**
   * Validates the documents against a JSON schema
   */
  whereJsonSchema(schema: Document): this {
    return this.addClause('and', { $jsonSchema: schema })
  }

  /**
   * Searches using the text index of the collection
   */
  whereText(
    search: string,
    options: { language?: string; caseSensitive?: boolean; diacriticSensitive?: boolean } = {}
  ): this {
    return this.addClause('and', {
      $text: {
        $search: String(search),
        ...(options.language !== undefined && { $language: options.language }),
        ...(options.caseSensitive !== undefined && { $caseSensitive: options.caseSensitive }),
        ...(options.diacriticSensitive !== undefined && {
          $diacriticSensitive: options.diacriticSensitive,
        }),
      },
    })
  }

  /**
   * Matches arrays that contain the value
   */
  whereArrayContains(field: string, value: unknown): this {
    return this.addCondition('and', field, { $in: this.resolveList(field, [value]) })
  }

  /**
   * Matches arrays that contain all the values
   */
  whereAll(field: string, values: readonly unknown[]): this {
    return this.addCondition('and', field, { $all: this.resolveList(field, values) })
  }

  whereSize(field: string, size: number): this {
    return this.addCondition('and', field, { $size: size })
  }

  /**
   * Matches arrays with at least one item that satisfies all the conditions
   */
  whereElemMatch(field: string, callback: (query: FilterBuilder) => void): this {
    const child = new FilterBuilder(this.resolver.nested(field))
    callback(child)
    return this.addCondition('and', field, { $elemMatch: child.toFilter() })
  }

  /**
   * Bits are given by a mask, or by a list of positions
   */
  whereBitsAllSet(field: string, bits: Bits): this {
    return this.addCondition('and', field, { $bitsAllSet: bits })
  }

  whereBitsAnySet(field: string, bits: Bits): this {
    return this.addCondition('and', field, { $bitsAnySet: bits })
  }

  whereBitsAllClear(field: string, bits: Bits): this {
    return this.addCondition('and', field, { $bitsAllClear: bits })
  }

  whereBitsAnyClear(field: string, bits: Bits): this {
    return this.addCondition('and', field, { $bitsAnyClear: bits })
  }

  /**
   * Sorts documents from the nearest to the farthest. Distances are in meters.
   * Requires a geospatial index.
   */
  whereNear(field: string, point: Position, distance: { min?: number; max?: number } = {}): this {
    return this.addCondition('and', field, { $near: this.#nearPoint(point, distance) })
  }

  /**
   * Same as "whereNear", with distances calculated on a sphere
   */
  whereNearSphere(
    field: string,
    point: Position,
    distance: { min?: number; max?: number } = {}
  ): this {
    return this.addCondition('and', field, { $nearSphere: this.#nearPoint(point, distance) })
  }

  #nearPoint(point: Position, { min, max }: { min?: number; max?: number }): Document {
    return {
      $geometry: { type: 'Point', coordinates: point },
      ...(min !== undefined && { $minDistance: min }),
      ...(max !== undefined && { $maxDistance: max }),
    }
  }

  /**
   * Matches the locations found inside a GeoJSON geometry
   */
  whereGeoWithin(field: string, geometry: Geometry): this {
    return this.addCondition('and', field, { $geoWithin: { $geometry: geometry } })
  }

  whereGeoIntersects(field: string, geometry: Geometry): this {
    return this.addCondition('and', field, { $geoIntersects: { $geometry: geometry } })
  }

  whereWithinBox(field: string, bottomLeft: Position, topRight: Position): this {
    return this.addCondition('and', field, { $geoWithin: { $box: [bottomLeft, topRight] } })
  }

  /**
   * The radius uses the unit of the coordinates
   */
  whereWithinCenter(field: string, center: Position, radius: number): this {
    return this.addCondition('and', field, { $geoWithin: { $center: [center, radius] } })
  }

  /**
   * The radius is in radians. Divide a distance by the radius of the Earth
   */
  whereWithinCenterSphere(field: string, center: Position, radius: number): this {
    return this.addCondition('and', field, { $geoWithin: { $centerSphere: [center, radius] } })
  }

  whereWithinPolygon(field: string, points: Position[]): this {
    return this.addCondition('and', field, { $geoWithin: { $polygon: points } })
  }

  /**
   * Calls the callback when the condition is truthy
   */
  if(condition: unknown, callback: (query: this) => void, otherwise?: (query: this) => void): this {
    if (condition) {
      callback(this)
    } else {
      otherwise?.(this)
    }

    return this
  }

  unless(
    condition: unknown,
    callback: (query: this) => void,
    otherwise?: (query: this) => void
  ): this {
    return this.if(!condition, callback, otherwise)
  }

  clearWhere(): this {
    this.clauses = []
    return this
  }

  /**
   * Compiles the conditions. As in SQL, "and" has precedence over "or".
   */
  toFilter(): Document {
    return FilterBuilder.compile(this.clauses)
  }

  protected static compile(clauses: Clause[]): Document {
    const groups: Document[][] = []
    for (const clause of clauses) {
      if (clause.boolean === 'or' || !groups.length) {
        groups.push([])
      }
      groups.at(-1)!.push(clause.filter)
    }

    const filters = groups.map(mergeFilters)
    return filters.length > 1 ? { $or: filters } : (filters[0] ?? {})
  }
}
