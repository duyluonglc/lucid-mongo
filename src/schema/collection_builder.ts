import type { CollationOptions, Document, SearchIndexDescription } from 'mongodb'

import * as errors from '../errors.ts'
import { toBsonValue } from '../query/filter_builder.ts'
import { FieldsBuilder, type IndexDefinition } from './field_builder.ts'
import type {
  IndexFields,
  IndexOptions,
  TimeSeriesOptions,
  ValidationOptions,
  VectorSearchIndexOptions,
} from '../types/migration.ts'

export interface EncryptedField {
  path: string
  bsonType: string

  /**
   * Allows conditions that check for equality
   */
  equality?: boolean
  contention?: number

  /**
   * Defaults to the names of the collection and the field
   */
  keyName?: string
}

export interface DataChange {
  filter: Document
  update: Document
}

export function toIndexSpec(fields: IndexFields): Document {
  if (typeof fields === 'string' || Array.isArray(fields)) {
    return Object.fromEntries([fields].flat().map((field) => [field, 1]))
  }
  return { ...fields }
}

/**
 * Describes a collection: its validator, indexes, options and the changes made
 * to the documents it already holds.
 */
export class CollectionBuilder extends FieldsBuilder {
  readonly indexDefinitions: IndexDefinition[]
  readonly droppedIndexes: IndexFields[] = []
  readonly searchIndexes: SearchIndexDescription[] = []
  readonly droppedSearchIndexes: string[] = []
  readonly updatedSearchIndexes: { name: string; definition: Document }[] = []
  readonly hiddenIndexes: { name: string; hidden: boolean }[] = []
  readonly dataChanges: DataChange[] = []
  readonly droppedFields: string[] = []
  readonly encryptedFields: EncryptedField[] = []

  /**
   * Options of "createCollection", or of "collMod" when the collection is altered
   */
  readonly collectionOptions: Document = {}
  rawSchema?: Document
  validationOptions: ValidationOptions = {}

  constructor(
    readonly name: string,
    readonly isAlter: boolean = false
  ) {
    const indexes: IndexDefinition[] = []
    super('', indexes)
    this.indexDefinitions = indexes
  }

  /**
   * True when the validator has to be written
   */
  get hasSchemaChanges(): boolean {
    return (
      this.fields.size > 0 ||
      this.droppedFields.length > 0 ||
      this.additional !== undefined ||
      this.rawSchema !== undefined
    )
  }

  /**
   * Field stored with Queryable Encryption, for the columns that have the
   * "queryable" option. Requires MongoDB 7, and it can not be changed later.
   */
  encrypted(name: string, options: Omit<EncryptedField, 'path'>): this {
    this.#onlyOnCreate('encrypted')
    this.encryptedFields.push({ path: name, ...options })
    return this
  }

  /**
   * Removes a field from the validator. The documents keep it, see "unsetField"
   */
  dropField(name: string): this {
    this.droppedFields.push(name)
    return this
  }

  /**
   * A "$jsonSchema" used as it is. The fields defined by the builder are added
   * to it
   */
  jsonSchema(schema: Document): this {
    this.rawSchema = schema
    return this
  }

  validation(options: ValidationOptions): this {
    this.validationOptions = options
    return this
  }

  /**
   * The "$jsonSchema" of the validator, merged with the current one
   */
  compileSchema(current?: Document): Document {
    const base: Document = this.rawSchema ?? current ?? {}
    const changes = this.compile()
    const properties: Document = { ...base.properties, ...changes.properties }
    const required = new Set<string>(base.required)

    for (const name of this.fields.keys()) {
      required.delete(name)
    }
    for (const name of changes.required ?? []) {
      required.add(name)
    }
    for (const name of this.droppedFields) {
      delete properties[name]
      required.delete(name)
    }

    const additional = changes.additionalProperties ?? base.additionalProperties
    if (additional === false) {
      properties._id ??= {}
    }

    const rest = { ...base }
    delete rest.properties
    delete rest.required
    return {
      bsonType: 'object',
      ...rest,
      ...(Object.keys(properties).length && { properties }),
      ...(required.size && { required: [...required] }),
      ...(additional !== undefined && { additionalProperties: additional }),
    }
  }

  index(fields: IndexFields, options: IndexOptions = {}): this {
    this.indexDefinitions.push({ spec: toIndexSpec(fields), options })
    return this
  }

  unique(fields: IndexFields, options: IndexOptions = {}): this {
    return this.index(fields, { ...options, unique: true })
  }

  /**
   * Removes the documents "seconds" after the date stored in the field
   */
  ttl(field: string, { seconds, ...options }: IndexOptions & { seconds: number }): this {
    return this.index(field, { ...options, expireAfterSeconds: seconds })
  }

  /**
   * A collection can only have one text index. Give an object to weight the fields
   */
  text(fields: string | string[] | Record<string, number>, options: IndexOptions = {}): this {
    const isWeighted = typeof fields === 'object' && !Array.isArray(fields)
    const names = isWeighted ? Object.keys(fields) : [fields].flat()

    this.indexDefinitions.push({
      spec: Object.fromEntries(names.map((name) => [name, 'text'])),
      options: { ...options, ...(isWeighted && { weights: fields }) },
    })
    return this
  }

  geo(field: string, options: IndexOptions = {}): this {
    return this.index({ [field]: '2dsphere' }, options)
  }

  hashed(field: string, options: IndexOptions = {}): this {
    return this.index({ [field]: 'hashed' }, options)
  }

  /**
   * Indexes all the fields, or all the fields found under the path
   */
  wildcard(path?: string, options: IndexOptions = {}): this {
    return this.index({ [path ? `${path}.$**` : '$**']: 1 }, options)
  }

  /**
   * Atlas Search index. Requires a server that runs the search process
   */
  searchIndex(name: string, definition: Document): this {
    this.searchIndexes.push({ name, definition })
    return this
  }

  /**
   * Atlas Vector Search index. Requires a server that runs the search process
   */
  vectorSearchIndex(field: string, options: VectorSearchIndexOptions): this {
    const { name, dimensions, similarity, quantization, filters = [] } = options

    this.searchIndexes.push({
      name: name ?? `${field}_vector`,
      type: 'vectorSearch',
      definition: {
        fields: [
          {
            type: 'vector',
            path: field,
            numDimensions: dimensions,
            similarity,
            ...(quantization && { quantization }),
          },
          ...filters.map((path) => ({ type: 'filter', path })),
        ],
      },
    })
    return this
  }

  /**
   * Accepts the name of an index, or the fields it was created with
   */
  dropIndex(nameOrFields: IndexFields): this {
    this.droppedIndexes.push(nameOrFields)
    return this
  }

  /**
   * Replaces the definition of a search index, which stays available meanwhile
   */
  updateSearchIndex(name: string, definition: Document): this {
    this.updatedSearchIndexes.push({ name, definition })
    return this
  }

  dropSearchIndex(name: string): this {
    this.droppedSearchIndexes.push(name)
    return this
  }

  /**
   * The query planner ignores a hidden index. Requires MongoDB 4.4
   */
  hideIndex(name: string): this {
    this.hiddenIndexes.push({ name, hidden: true })
    return this
  }

  unhideIndex(name: string): this {
    this.hiddenIndexes.push({ name, hidden: false })
    return this
  }

  #onlyOnCreate(method: string) {
    if (this.isAlter) {
      throw new errors.E_INVALID_MONGO_QUERY([
        `"${method}" can only be used when the collection is created`,
      ])
    }
  }

  /**
   * Requires MongoDB 5.0. When altering, only the granularity and the expiration
   * can change
   */
  timeSeries({ expireAfterSeconds, ...timeseries }: Partial<TimeSeriesOptions>): this {
    if (this.isAlter && (timeseries.timeField || timeseries.metaField)) {
      this.#onlyOnCreate('timeField')
    }

    if (Object.keys(timeseries).length) {
      this.collectionOptions.timeseries = timeseries
    }
    if (expireAfterSeconds !== undefined) {
      this.collectionOptions.expireAfterSeconds = expireAfterSeconds
    }
    return this
  }

  capped({ size, max }: { size: number; max?: number }): this {
    this.#onlyOnCreate('capped')
    Object.assign(this.collectionOptions, { capped: true, size, ...(max !== undefined && { max }) })
    return this
  }

  /**
   * Stores the documents in the order of their "_id". Requires MongoDB 5.3
   */
  clustered({ name }: { name?: string } = {}): this {
    this.#onlyOnCreate('clustered')
    this.collectionOptions.clusteredIndex = {
      key: { _id: 1 },
      unique: true,
      ...(name && { name }),
    }
    return this
  }

  collation(collation: CollationOptions): this {
    this.#onlyOnCreate('collation')
    this.collectionOptions.collation = collation
    return this
  }

  /**
   * Requires MongoDB 6.0
   */
  changeStreamPreAndPostImages(enabled: boolean = true): this {
    this.collectionOptions.changeStreamPreAndPostImages = { enabled }
    return this
  }

  /**
   * Merges options of the server as they are
   */
  options(options: Document): this {
    Object.assign(this.collectionOptions, options)
    return this
  }

  renameField(from: string, to: string): this {
    this.dataChanges.push({
      filter: { [from]: { $exists: true } },
      update: { $rename: { [from]: to } },
    })
    return this
  }

  unsetField(...names: string[]): this {
    this.dataChanges.push({
      filter: { $or: names.map((name) => ({ [name]: { $exists: true } })) },
      update: { $unset: Object.fromEntries(names.map((name) => [name, ''])) },
    })
    return this
  }

  /**
   * Sets the value on all the documents
   */
  setField(name: string, value: unknown): this {
    this.dataChanges.push({ filter: {}, update: { $set: { [name]: toBsonValue(value) } } })
    return this
  }
}
