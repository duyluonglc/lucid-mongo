import string from '@poppinss/utils/string'

import { BaseModel } from '../orm/base_model.ts'
import { EmbeddedModel } from '../orm/embedded_model.ts'
import type { ObjectStats, ValueKind, ValueStats } from './inspector.ts'

/**
 * Names used by the generated files, or by the types of their properties
 */
const RESERVED_CLASSES = new Set([
  ...['BaseModel', 'EmbeddedModel', 'DateTime', 'ObjectId', 'UUID', 'Decimal128', 'Long', 'Binary'],
  ...['Array', 'Boolean', 'Buffer', 'Date', 'Error', 'Function', 'Map', 'Number', 'Object'],
  ...['Promise', 'Record', 'RegExp', 'Set', 'String', 'Symbol'],
])

/**
 * Types of the values that are read as they are, without a dedicated column
 */
const RAW_TYPES: Record<Exclude<ValueKind, 'object' | 'geoPoint' | 'array' | 'null'>, string> = {
  objectId: 'ObjectId',
  string: 'string',
  hexString: 'string',
  emptyString: 'string',
  integer: 'number',
  double: 'number',
  long: 'Long',
  decimal: 'Decimal128',
  boolean: 'boolean',
  date: 'Date',
  uuid: 'UUID',
  binary: 'Binary',
  vector: 'Binary',
  encrypted: 'Binary',
  regex: 'RegExp',
  other: 'unknown',
}
const MONGODB_TYPES = new Set(['ObjectId', 'Long', 'Decimal128', 'UUID', 'Binary'])

/**
 * Names of the kinds in the comments
 */
const KIND_LABELS: Partial<Record<ValueKind, string>> = {
  hexString: 'string',
  emptyString: 'string',
  integer: 'number',
  double: 'number',
  geoPoint: 'object',
}

type Column = {
  decorator: string
  options?: string[]
  type: string
  comment?: string
}

const isIdentifier = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name)
const quote = (value: string) =>
  `'${JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`

const asClassName = (name: string) => {
  const className = string.pascalCase(string.singular(name.replaceAll(/[^\p{L}\p{N}]+/gu, '_')))
  return isIdentifier(className) ? className : `Model${className.replaceAll(/\W/g, '')}`
}

/**
 * Name of the model of a collection
 */
export function modelNameOf(collection: string): string {
  const name = asClassName(collection)
  return RESERVED_CLASSES.has(name) ? `${name}Model` : name
}

/**
 * Writes the source code of a model from the documents of its collection
 */
export class ModelWriter {
  /**
   * What the developer has to check
   */
  readonly warnings: string[] = []

  #ormImports = new Set(['BaseModel', 'column'])
  #mongodbImports = new Set<string>()
  #usesLuxon = false
  #classNames: Set<string>
  #embedded: string[] = []

  constructor(
    readonly name: string,
    private readonly options: { collection: string; connection?: string; stats: ObjectStats }
  ) {
    this.#classNames = new Set([...RESERVED_CLASSES, name])
  }

  write(): string {
    const { collection, connection, stats } = this.options
    const id = stats.fields.get('_id')
    const isAssigned = !!id && !this.#kinds(id).includes('objectId')

    const statics = [
      connection && `  static connection = ${quote(connection)}`,
      BaseModel.namingStrategy.collectionName({ name: this.name } as any) !== collection &&
        `  static collection = ${quote(collection)}`,
      isAssigned && '  static selfAssignPrimaryKey = true',
    ].filter(Boolean)

    const body = [
      ...(statics.length ? [statics.join('\n')] : []),
      ...this.#columns(stats, this.name, false),
    ].join('\n\n')
    const model = `export default class ${this.name} extends BaseModel {\n${body}\n}`

    const imports = [
      this.#usesLuxon && `import type { DateTime } from 'luxon'`,
      this.#mongodbImports.size &&
        `import type { ${[...this.#mongodbImports].sort().join(', ')} } from 'mongodb'`,
      `import { ${[...this.#ormImports].sort().join(', ')} } from 'lucid-mongo/orm'`,
    ].filter(Boolean)

    return `${[imports.join('\n'), ...this.#embedded, model].join('\n\n')}\n`
  }

  /**
   * Kinds of the values, without the missing ones
   */
  #kinds(value: ValueStats): Exclude<ValueKind, 'null'>[] {
    return [...value.kinds.keys()].filter((kind) => kind !== 'null')
  }

  #columns(stats: ObjectStats, owner: string, isEmbedded: boolean): string[] {
    const prototype = isEmbedded ? EmbeddedModel.prototype : BaseModel.prototype
    const names = new Set<string>(['id'])
    const isTimestamp = (name: string) =>
      ['createdAt', 'updatedAt', 'deletedAt'].includes(string.camelCase(name))

    const fields = [...stats.fields].sort(
      ([a], [b]) =>
        Number(b === '_id') - Number(a === '_id') || Number(isTimestamp(a)) - Number(isTimestamp(b))
    )

    const columns: string[] = []
    for (const [field, value] of fields) {
      // Added by the server to the documents with queryable encryption
      if (field === '__safeContent__') {
        continue
      }
      if (field === '' || field.includes('.') || field.startsWith('$')) {
        this.warnings.push(
          `The field ${quote(field)} is skipped, its name can not be used in paths`
        )
        continue
      }

      const isPrimary = field === '_id'
      const attribute = isPrimary ? 'id' : this.#attributeName(field, names, prototype)
      const column = isPrimary
        ? this.#primaryColumn(value)
        : this.#column(value, attribute, owner, isEmbedded)

      if (column.comment) {
        this.warnings.push(`${owner}.${attribute}: ${column.comment}`)
      }

      const options = [...(column.options ?? [])]
      const defaultName = BaseModel.namingStrategy.columnName(BaseModel as any, attribute)
      if (!isPrimary && defaultName !== field) {
        options.unshift(`columnName: ${quote(field)}`)
      }

      const isOptional = value.count < stats.count
      const isNullable = value.kinds.has('null') && column.type !== 'unknown'
      columns.push(
        [
          ...(column.comment ? [`  // ${column.comment}`] : []),
          `  @${this.#call(column.decorator, options)}`,
          `  declare ${attribute}${isOptional ? '?' : ''}: ${column.type}${isNullable ? ' | null' : ''}`,
        ].join('\n')
      )
    }

    return columns
  }

  /**
   * The decorators of the embedded models have their first argument already
   */
  #call(decorator: string, options: string[]): string {
    const argument = options.length ? `{ ${options.join(', ')} }` : ''
    return decorator.endsWith(')')
      ? `${decorator.slice(0, -1)}${argument && `, ${argument}`})`
      : `${decorator}(${argument})`
  }

  #attributeName(field: string, names: Set<string>, prototype: object): string {
    let base = string.camelCase(field).replaceAll(/[^\w$]/g, '')
    if (!isIdentifier(base)) {
      base = `field${base}`
    }
    if (base in prototype || base === 'id') {
      base = `${base}Field`
    }

    let name = base
    for (let index = 2; names.has(name); index++) {
      name = `${base}_${index}`
    }
    names.add(name)
    return name
  }

  #primaryColumn(value: ValueStats): Column {
    const kinds = this.#kinds(value)
    const isUuid = kinds.length === 1 && kinds[0] === 'uuid'
    return {
      decorator: isUuid ? 'column.uuid' : 'column',
      options: ['isPrimary: true'],
      type: this.#rawType(value, 2),
      comment: this.#mixedComment(value),
    }
  }

  #column(value: ValueStats, attribute: string, owner: string, isEmbedded: boolean): Column {
    const kinds = this.#kinds(value)
    const only = (...allowed: ValueKind[]) =>
      kinds.length > 0 && kinds.every((kind) => allowed.includes(kind))
    const comment = this.#mixedComment(value)

    if (kinds.length === 0) {
      return { decorator: 'column', type: 'unknown', comment: 'Only null values were found' }
    }

    if (kinds.includes('objectId') && only('objectId', 'hexString', 'emptyString')) {
      return { decorator: 'column.objectId', type: this.#use('ObjectId'), comment }
    }

    if (only('date')) {
      this.#usesLuxon = true
      const timestamps: Record<string, string[]> = {
        createdAt: ['autoCreate: true'],
        updatedAt: ['autoCreate: true', 'autoUpdate: true'],
      }
      return {
        decorator: 'column.dateTime',
        options: isEmbedded ? [] : timestamps[attribute],
        type: 'DateTime',
      }
    }

    // Some integers are too big for a number
    if (kinds.includes('long') && only('long', 'integer')) {
      return { decorator: 'column.bigint', type: 'bigint' }
    }
    if (only('decimal')) {
      return { decorator: 'column.decimal', type: 'string' }
    }
    if (only('uuid')) {
      return { decorator: 'column.uuid', type: this.#use('UUID') }
    }
    if (only('binary')) {
      return { decorator: 'column.binary', type: 'Buffer' }
    }
    if (only('vector')) {
      return { decorator: 'column.vector', type: 'number[]' }
    }
    if (only('geoPoint')) {
      return { decorator: 'column.geoPoint', type: '{ longitude: number; latitude: number }' }
    }
    if (only('encrypted')) {
      return this.#encryptedColumn(value)
    }

    if (only('object', 'geoPoint') && this.#isEmbedded(value.object!)) {
      const model = this.#embeddedModel(attribute, owner, value.object!)
      this.#ormImports.add('embedsOne')
      return { decorator: `embedsOne(() => ${model})`, type: model }
    }

    if (only('array') && value.items) {
      const { items } = value
      const itemKinds = [...items.kinds.keys()]

      if (
        itemKinds.includes('objectId') &&
        itemKinds.every((kind) => ['objectId', 'hexString'].includes(kind))
      ) {
        return {
          decorator: 'column.objectId',
          type: `${this.#use('ObjectId')}[]`,
          comment: this.#mixedComment(items),
        }
      }

      const areObjects =
        itemKinds.length > 0 && itemKinds.every((kind) => ['object', 'geoPoint'].includes(kind))
      if (areObjects && this.#isEmbedded(items.object!)) {
        const model = this.#embeddedModel(attribute, owner, items.object!)
        this.#ormImports.add('embedsMany')
        return { decorator: `embedsMany(() => ${model})`, type: `${model}[]` }
      }
    }

    return {
      decorator: 'column',
      options: attribute === 'password' ? ['serializeAs: null'] : [],
      type: this.#rawType(value, 2),
      comment,
    }
  }

  #encryptedColumn({ encryptionTypes }: ValueStats): Column {
    const isRandom = encryptionTypes.has(2)
    const isDeterministic = encryptionTypes.has(1)
    return {
      decorator: 'column.encrypted',
      options: [
        ...(isDeterministic ? ['equality: true'] : []),
        ...(isRandom || isDeterministic ? [] : ['queryable: true']),
      ],
      type: 'unknown',
      comment: 'Encrypted value: set its type, and check the options',
    }
  }

  /**
   * Only the documents embedded with a relationship have an id. The other
   * objects are plain values, so they keep the names of the database.
   */
  #isEmbedded(stats: ObjectStats): boolean {
    const id = stats.fields.get('_id')
    return id?.count === stats.count && [...id.kinds.keys()].join() === 'objectId'
  }

  #embeddedModel(attribute: string, owner: string, stats: ObjectStats): string {
    const base = `${owner}${asClassName(attribute)}`
    let name = base
    for (let index = 2; this.#classNames.has(name); index++) {
      name = `${base}${index}`
    }
    this.#classNames.add(name)
    this.#ormImports.add('EmbeddedModel')

    const columns = this.#columns(stats, name, true).join('\n\n')
    this.#embedded.push(`export class ${name} extends EmbeddedModel {\n${columns}\n}`)
    return name
  }

  #use(type: string): string {
    if (MONGODB_TYPES.has(type)) {
      this.#mongodbImports.add(type)
    }
    return type
  }

  #mixedComment(value: ValueStats): string | undefined {
    const counts = new Map<string, number>()
    for (const kind of this.#kinds(value)) {
      const label = KIND_LABELS[kind] ?? kind
      counts.set(label, (counts.get(label) ?? 0) + value.kinds.get(kind)!)
    }

    if (counts.size > 1) {
      const list = [...counts].sort(([, a], [, b]) => b - a)
      return `Different types were found: ${list.map(([name, count]) => `${name} (${count})`).join(', ')}`
    }
  }

  /**
   * Type of the values as they are in the database, without "null"
   */
  #rawType(value: ValueStats, indent: number): string {
    const types = new Set<string>()
    for (const kind of this.#kinds(value)) {
      if (kind === 'object' || kind === 'geoPoint') {
        types.add(this.#objectType(value.object!, indent))
      } else if (kind === 'array') {
        types.add(this.#arrayType(value.items!, indent))
      } else {
        types.add(this.#use(RAW_TYPES[kind]))
      }
    }

    return types.size === 0 || types.has('unknown') ? 'unknown' : [...types].join(' | ')
  }

  #arrayType(items: ValueStats, indent: number): string {
    const type = this.#nullableType(items, indent)
    return /^[\w[\]]+$/.test(type) ? `${type}[]` : `Array<${type}>`
  }

  #nullableType(value: ValueStats, indent: number): string {
    const type = this.#rawType(value, indent)
    return value.kinds.has('null') && type !== 'unknown' ? `${type} | null` : type
  }

  #objectType(stats: ObjectStats, indent: number): string {
    if (stats.isDictionary || stats.fields.size === 0) {
      return 'Record<string, unknown>'
    }

    const spaces = ' '.repeat(indent)
    const lines = [...stats.fields].map(([field, value]) => {
      const name = isIdentifier(field) ? field : quote(field)
      const isOptional = value.count < stats.count
      return `${spaces}  ${name}${isOptional ? '?' : ''}: ${this.#nullableType(value, indent + 2)}`
    })
    return `{\n${lines.join('\n')}\n${spaces}}`
  }
}
