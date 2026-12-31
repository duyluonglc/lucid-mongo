import { BSON } from 'mongodb'
import type {
  AnyBulkWriteOperation,
  BulkWriteOptions,
  BulkWriteResult,
  DeleteResult,
  Document,
  InsertManyResult,
  InsertOneResult,
  UpdateResult,
} from 'mongodb'

import * as errors from '../errors.ts'
import { UpdateBuilder } from './update_builder.ts'
import { BulkBuilder, type BulkOptions } from './bulk_builder.ts'
import { SimplePaginator } from './simple_paginator.ts'
import { normalizeError } from '../client/normalize_error.ts'
import type { QueryClient } from '../client/query_client.ts'
import {
  FilterBuilder,
  isPlainObject,
  mergeFilters,
  rawResolver,
  toBsonValue,
} from './filter_builder.ts'
import type {
  CompiledQuery,
  CursorPage,
  FieldResolver,
  QueryOptions,
  SearchOptions,
  VectorSearchOptions,
  SortDirection,
} from '../types/query.ts'

/**
 * Values to set, or a callback that uses the update operators
 */
export type UpdateInput = Record<string, unknown> | ((update: UpdateBuilder) => void)

/**
 * Pipeline stages added by the relationships. The list is shared by a query and
 * the child queries given to the "where" callbacks.
 */
interface LookupState {
  stages: Document[]
  fields: string[]
}

function toPositiveInteger(name: string, value: unknown, min: number): number {
  const number = Number(value)
  if (!Number.isInteger(number) || number < min) {
    throw new errors.E_INVALID_MONGO_QUERY([`"${name}" must be an integer, and at least ${min}`])
  }

  return number
}

function pickOptions(options: Document, names: string[]): Document {
  return Object.fromEntries(
    names.filter((name) => options[name] !== undefined).map((name) => [name, options[name]])
  )
}

/**
 * Builds and executes queries for a collection. The query is executed by "exec"
 * or by awaiting the query builder.
 */
export class QueryBuilder<Row = Document> extends FilterBuilder implements PromiseLike<Row[]> {
  protected projection: Document = {}
  protected sorts: [field: string, direction: 1 | -1 | Document][] = []
  protected limitValue?: number
  protected offsetValue?: number
  protected queryOptions: QueryOptions = {}
  protected debugQueries?: boolean

  /**
   * Name of the model, for the "mongo:query" event
   */
  protected modelName?: string

  /**
   * Stages needed to evaluate the filter
   */
  protected lookups: LookupState = { stages: [], fields: [] }

  /**
   * Stages that must be the first ones, like a search
   */
  protected sourceStages: Document[] = []

  /**
   * Field that receives the distance calculated by "whereNear"
   */
  protected distanceField?: string

  /**
   * Stages that reduce the matching documents
   */
  protected groupStages: Document[] = []

  /**
   * Stages that add computed fields to the results
   */
  protected computedStages: Document[] = []
  protected computedFields: string[] = []

  /**
   * Filters that apply no matter which conditions are added to the query
   */
  protected constraints: Document[] = []

  /**
   * Constraints that need a query to be evaluated
   */
  protected deferred: (() => Promise<Document>)[] = []

  constructor(
    readonly client: QueryClient,
    readonly collectionName: string,
    resolver: FieldResolver = rawResolver
  ) {
    super(resolver)
  }

  protected newInstance(): this {
    return new QueryBuilder<Row>(this.client, this.collectionName, this.resolver) as this
  }

  protected override newChild(resolver?: FieldResolver): FilterBuilder {
    if (resolver) {
      return new FilterBuilder(resolver)
    }

    const child = this.newInstance()
    child.lookups = this.lookups
    return child
  }

  clone(): this {
    const clone = this.newInstance()
    clone.clauses = [...this.clauses]
    clone.projection = { ...this.projection }
    clone.sorts = [...this.sorts]
    clone.limitValue = this.limitValue
    clone.offsetValue = this.offsetValue
    clone.queryOptions = { ...this.queryOptions }
    clone.debugQueries = this.debugQueries
    clone.modelName = this.modelName
    clone.lookups = { stages: [...this.lookups.stages], fields: [...this.lookups.fields] }
    clone.sourceStages = [...this.sourceStages]
    clone.distanceField = this.distanceField
    clone.groupStages = [...this.groupStages]
    clone.constraints = [...this.constraints]
    clone.deferred = [...this.deferred]
    clone.computedStages = [...this.computedStages]
    clone.computedFields = [...this.computedFields]
    return clone
  }

  /**
   * Fields to fetch. The "_id" is always there, unless you exclude it.
   */
  select(...fields: (string | string[])[]): this {
    for (const field of fields.flat()) {
      if (field !== '*') {
        this.projection[this.resolveField(field)] = 1
      }
    }
    return this
  }

  /**
   * Fields to leave out
   */
  exclude(...fields: (string | string[])[]): this {
    fields.flat().forEach((field) => (this.projection[this.resolveField(field)] = 0))
    return this
  }

  /**
   * Fetches a part of an array
   */
  selectSlice(field: string, count: number): this
  selectSlice(field: string, skip: number, count: number): this
  selectSlice(field: string, ...range: number[]): this {
    this.projection[this.resolveField(field)] = { $slice: range.length > 1 ? range : range[0] }
    return this
  }

  /**
   * Fetches the first item of an array that matches the conditions
   */
  selectElemMatch(field: string, callback: (query: FilterBuilder) => void): this {
    const child = new FilterBuilder(this.resolver.nested(field))
    callback(child)
    this.projection[this.resolveField(field)] = { $elemMatch: child.toFilter() }
    return this
  }

  /**
   * Adds metadata to the results, like the score of a text search
   */
  selectMeta(alias: string, meta: string = 'textScore'): this {
    this.projection[alias] = { $meta: meta }
    return this
  }

  /**
   * Merges a MongoDB projection as it is
   */
  selectRaw(projection: Document): this {
    Object.assign(this.projection, projection)
    return this
  }

  clearSelect(): this {
    this.projection = {}
    return this
  }

  orderBy(field: string, direction?: SortDirection): this
  orderBy(fields: (string | { field: string; direction?: SortDirection })[]): this
  orderBy(
    field: string | (string | { field: string; direction?: SortDirection })[],
    direction: SortDirection = 'asc'
  ): this {
    const entries = Array.isArray(field) ? field : [{ field, direction }]

    for (const entry of entries) {
      const sort = typeof entry === 'string' ? { field: entry } : entry
      const order = String(sort.direction ?? 'asc').toLowerCase()
      if (order !== 'asc' && order !== 'desc') {
        throw new errors.E_INVALID_MONGO_QUERY([`Unknown sort direction "${order}"`])
      }

      const path = this.computedFields.includes(sort.field)
        ? sort.field
        : this.resolveField(sort.field)
      this.sorts.push([path, order === 'asc' ? 1 : -1])
    }

    return this
  }

  /**
   * Adds the distance calculated by "whereNear" to the results, in meters
   */
  selectDistance(alias: string = 'distance'): this {
    this.distanceField = alias
    this.computedFields.push(alias)
    return this
  }

  /**
   * Sorts by metadata, like the score of a text search
   */
  orderByMeta(alias: string, meta: string = 'textScore'): this {
    this.sorts.push([alias, { $meta: meta }])
    return this
  }

  clearOrder(): this {
    this.sorts = []
    return this
  }

  limit(value: number): this {
    this.limitValue = toPositiveInteger('limit', value, 1)
    return this
  }

  clearLimit(): this {
    this.limitValue = undefined
    return this
  }

  offset(value: number): this {
    this.offsetValue = toPositiveInteger('offset', value, 0)
    return this
  }

  skip(value: number): this {
    return this.offset(value)
  }

  clearOffset(): this {
    this.offsetValue = undefined
    return this
  }

  forPage(page: number, perPage: number = 20): this {
    const pageNumber = toPositiveInteger('page', page, 1)
    return this.limit(perPage).offset((pageNumber - 1) * perPage)
  }

  protected addSearch(stage: Document, scoreAs: string | false, meta: string): this {
    if (this.sourceStages.length) {
      throw new errors.E_INVALID_MONGO_QUERY(['A query supports a single search'])
    }

    this.sourceStages.push(stage)
    if (scoreAs) {
      this.sourceStages.push({ $set: { [scoreAs]: { $meta: meta } } })
      this.computedFields.push(scoreAs)
    }
    return this
  }

  /**
   * Full-text search, with a search index. The results are sorted by relevance,
   * and their score is stored in the field "score". The operators are the ones of
   * MongoDB, and the field names are the ones of the database:
   *
   *   query.search({ text: { path: 'title', query: 'coffee' } })
   *
   * Requires MongoDB Atlas, or a deployment with MongoDB Search.
   */
  search(operator: Document, { index, scoreAs = 'score', ...options }: SearchOptions = {}): this {
    const stage = { $search: { ...(index && { index }), ...operator, ...options } }
    return this.addSearch(stage, scoreAs, 'searchScore')
  }

  /**
   * Finds the documents with the closest vectors, with a vector search index.
   * The other conditions of the query are applied to the results. Use "filter" to
   * apply them before the search, which requires fields declared by the index.
   *
   * Requires MongoDB Atlas, or a deployment with MongoDB Search.
   */
  vectorSearch(
    field: string,
    vector: readonly number[],
    { index, limit, numCandidates, exact, filter, scoreAs = 'score' }: VectorSearchOptions
  ): this {
    const path = this.resolveField(field)
    const builder = new FilterBuilder(this.resolver)
    filter?.(builder)
    const conditions = builder.toFilter()

    const stage = {
      $vectorSearch: {
        index: index ?? `${path}_vector`,
        path,
        queryVector: Array.from(vector),
        limit: toPositiveInteger('limit', limit, 1),
        ...(exact ? { exact } : { numCandidates: numCandidates ?? limit * 20 }),
        ...(Object.keys(conditions).length && { filter: conditions }),
      },
    }
    return this.addSearch(stage, scoreAs, 'vectorSearchScore')
  }

  /**
   * Merges options forwarded to the driver
   */
  options(options: QueryOptions): this {
    Object.assign(this.queryOptions, options)
    return this
  }

  hint(hint: QueryOptions['hint']): this {
    return this.options({ hint })
  }

  collation(collation: QueryOptions['collation']): this {
    return this.options({ collation })
  }

  comment(comment: unknown): this {
    return this.options({ comment })
  }

  maxTimeMS(maxTimeMS: number): this {
    return this.options({ maxTimeMS })
  }

  readPreference(readPreference: QueryOptions['readPreference']): this {
    return this.options({ readPreference })
  }

  readConcern(readConcern: QueryOptions['readConcern']): this {
    return this.options({ readConcern })
  }

  writeConcern(writeConcern: QueryOptions['writeConcern']): this {
    return this.options({ writeConcern })
  }

  allowDiskUse(allowDiskUse: boolean = true): this {
    return this.options({ allowDiskUse })
  }

  batchSize(batchSize: number): this {
    return this.options({ batchSize })
  }

  /**
   * Emits the "mongo:query" event for this query
   */
  debug(debug: boolean = true): this {
    this.debugQueries = debug
    return this
  }

  protected get session() {
    return this.client.session && { session: this.client.session }
  }

  /**
   * True when a filter is not enough to find the documents
   */
  protected get filterRequiresPipeline() {
    return this.lookups.stages.length > 0 || this.sourceStages.length > 0
  }

  protected get requiresPipeline() {
    return (
      this.filterRequiresPipeline ||
      this.distanceField !== undefined ||
      this.groupStages.length > 0 ||
      this.computedStages.length > 0
    )
  }

  protected readOptions(): Document {
    return pickOptions(this.queryOptions, [
      'collation',
      'hint',
      'comment',
      'maxTimeMS',
      'readPreference',
      'readConcern',
      'let',
    ])
  }

  protected writeOptions(): Document {
    return pickOptions(this.queryOptions, [
      'collation',
      'hint',
      'comment',
      'maxTimeMS',
      'writeConcern',
      'let',
    ])
  }

  protected execute<Result>(
    operation: string,
    command: Document,
    callback: () => Promise<Result>
  ): Promise<Result> {
    return this.client.execute(
      {
        collection: this.collectionName,
        operation,
        command,
        model: this.modelName,
        debug: this.debugQueries,
      },
      callback
    )
  }

  override toFilter(): Document {
    return mergeFilters([super.toFilter(), ...this.constraints])
  }

  /**
   * True when the conditions are joined with "or"
   */
  protected get hasAlternatives() {
    return this.clauses.some((clause, index) => index > 0 && clause.boolean === 'or')
  }

  /**
   * Condition on the distance. MongoDB rejects it within an aggregation, which
   * has a stage for it.
   */
  protected get nearClause() {
    if (this.hasAlternatives) {
      return undefined
    }

    return this.clauses.find(({ filter }) => {
      const [condition] = Object.values(filter)
      return isPlainObject(condition) && ('$near' in condition || '$nearSphere' in condition)
    })
  }

  #geoNearStages(filter: Document): Document[] {
    const [[field, condition]] = Object.entries(filter)
    const { $geometry, $minDistance, $maxDistance } = condition.$near ?? condition.$nearSphere

    return [
      {
        $geoNear: {
          near: $geometry,
          key: field,
          distanceField: this.distanceField ?? '__distance',
          spherical: true,
          ...($minDistance !== undefined && { minDistance: $minDistance }),
          ...($maxDistance !== undefined && { maxDistance: $maxDistance }),
        },
      },
      ...(this.distanceField ? [] : [{ $unset: '__distance' }]),
    ]
  }

  /**
   * Must be called before compiling a query that is going to be executed
   */
  protected async resolveDeferred(): Promise<void> {
    const deferred = this.deferred
    this.deferred = []

    for (const callback of deferred) {
      this.constraints.push(await callback())
    }
  }

  /**
   * Stages that filter the documents. The conditions that do not depend on a
   * relationship are evaluated first when possible, so they can use an index.
   */
  protected matchStages(): Document[] {
    const { stages: lookups, fields } = this.lookups
    const near = this.nearClause
    const clauses = near ? this.clauses.filter((clause) => clause !== near) : this.clauses
    const stages: Document[] = [
      ...this.sourceStages,
      ...(near ? this.#geoNearStages(near.filter) : []),
    ]

    if (!lookups.length) {
      const filter = mergeFilters([FilterBuilder.compile(clauses), ...this.constraints])
      return Object.keys(filter).length ? [...stages, { $match: filter }] : stages
    }

    const canSplit = !this.hasAlternatives
    const early = canSplit ? clauses.filter((clause) => !clause.usesLookup) : []
    const late = canSplit ? clauses.filter((clause) => clause.usesLookup) : clauses

    const earlyFilter = mergeFilters([...this.constraints, ...early.map(({ filter }) => filter)])
    if (Object.keys(earlyFilter).length) {
      stages.push({ $match: earlyFilter })
    }

    stages.push(...lookups)
    if (late.length) {
      stages.push({ $match: FilterBuilder.compile(late) })
    }
    stages.push({ $unset: fields })
    return stages
  }

  /**
   * True when only the selected fields are fetched
   */
  protected get isInclusive() {
    return Object.entries(this.projection).some(
      ([field, value]) => field !== '_id' && (value === 1 || value?.$elemMatch !== undefined)
    )
  }

  /**
   * Some operators have another meaning in a pipeline, where they are expressions
   */
  #projectionStages(): Document[] {
    const slices: Document = {}
    const projection: Document = {}

    for (const [field, value] of Object.entries(this.projection)) {
      if (value?.$elemMatch !== undefined) {
        throw new errors.E_INVALID_MONGO_QUERY([
          '"selectElemMatch" can not be used along with a relationship or a search',
        ])
      }

      if (value?.$slice === undefined) {
        projection[field] = value
        continue
      }

      slices[field] = { $slice: [`$${field}`, ...[value.$slice].flat()] }
      if (this.isInclusive) {
        projection[field] = 1
      }
    }

    if (this.isInclusive) {
      this.computedFields.forEach((field) => (projection[field] = 1))
    }

    return [
      ...(Object.keys(slices).length ? [{ $set: slices }] : []),
      ...(Object.keys(projection).length ? [{ $project: projection }] : []),
    ]
  }

  protected toPipeline(): Document[] {
    const stages = [...this.matchStages(), ...this.groupStages]
    const sortsComputed = this.sorts.some(([field]) => this.computedFields.includes(field))

    if (sortsComputed) {
      stages.push(...this.computedStages)
    }
    if (this.sorts.length) {
      stages.push({ $sort: Object.fromEntries(this.sorts) })
    }
    if (this.offsetValue) {
      stages.push({ $skip: this.offsetValue })
    }
    if (this.limitValue) {
      stages.push({ $limit: this.limitValue })
    }
    if (!sortsComputed) {
      stages.push(...this.computedStages)
    }

    stages.push(...this.#projectionStages())
    return stages
  }

  /**
   * The query as it is sent to the database
   */
  toMQL(): CompiledQuery {
    const options = {
      ...this.readOptions(),
      ...pickOptions(this.queryOptions, ['allowDiskUse', 'batchSize']),
    }

    if (this.requiresPipeline) {
      return {
        collection: this.collectionName,
        operation: 'aggregate',
        pipeline: this.toPipeline(),
        options,
      }
    }

    return {
      collection: this.collectionName,
      operation: 'find',
      filter: this.toFilter(),
      options: {
        ...(Object.keys(this.projection).length && { projection: this.projection }),
        ...(this.sorts.length && { sort: Object.fromEntries(this.sorts) }),
        ...(this.offsetValue && { skip: this.offsetValue }),
        ...(this.limitValue && { limit: this.limitValue }),
        ...options,
      },
    }
  }

  protected async openCursor(query: CompiledQuery) {
    const collection = this.client.collection(this.collectionName)
    const options = { ...query.options, ...this.session }

    return query.operation === 'find'
      ? collection.find(await this.client.seal(query.filter, true), options)
      : collection.aggregate(await this.client.adaptPipeline(query.pipeline), options)
  }

  /**
   * Fetches the documents as they are stored
   */
  protected async fetchDocuments(): Promise<Document[]> {
    await this.resolveDeferred()
    const query = this.toMQL()
    const { collection, operation, ...command } = query
    return this.execute(operation, command, async () => {
      const cursor = await this.openCursor(query)
      return cursor.toArray()
    })
  }

  /**
   * Converts documents to rows
   */
  protected async hydrate(documents: Document[]): Promise<Row[]> {
    return documents as Row[]
  }

  async exec(): Promise<Row[]> {
    return this.hydrate(await this.fetchDocuments())
  }

  then<Result = Row[], Failure = never>(
    onFulfilled?: ((rows: Row[]) => Result | PromiseLike<Result>) | null,
    onRejected?: ((reason: any) => Failure | PromiseLike<Failure>) | null
  ): Promise<Result | Failure> {
    return this.exec().then(onFulfilled, onRejected)
  }

  catch<Failure = never>(
    onRejected?: ((reason: any) => Failure | PromiseLike<Failure>) | null
  ): Promise<Row[] | Failure> {
    return this.exec().catch(onRejected)
  }

  finally(onFinally?: (() => void) | null): Promise<Row[]> {
    return this.exec().finally(onFinally)
  }

  async first(): Promise<Row | null> {
    const [document] = await this.clone().limit(1).fetchDocuments()
    if (!document) {
      return null
    }

    const [row] = await this.hydrate([document])
    return row
  }

  async firstOrFail(): Promise<Row> {
    const row = await this.first()
    if (row === null) {
      throw new errors.E_ROW_NOT_FOUND()
    }

    return row
  }

  async exists(): Promise<boolean> {
    const query = this.clone()
    query.projection = { _id: 1 }
    query.computedStages = []
    query.computedFields = []
    query.sorts = []
    const documents = await query.limit(1).fetchDocuments()
    return documents.length > 0
  }

  /**
   * Values of a single field
   */
  async pluck<Value = unknown>(field: string): Promise<Value[]> {
    const path = this.resolveField(field)
    const query = this.clone()
    query.projection = path === '_id' ? { _id: 1 } : { [path]: 1, _id: 0 }

    const documents = await query.fetchDocuments()
    return documents.map((document) =>
      path.split('.').reduce<any>((value, key) => value?.[key], document)
    )
  }

  /**
   * Yields the rows one by one, without loading all of them in memory
   */
  async *cursor(): AsyncGenerator<Row, void, void> {
    for await (const rows of this.chunks(this.queryOptions.batchSize ?? 100)) {
      yield* rows
    }
  }

  /**
   * Yields lists with up to "size" rows
   */
  async *chunks(size: number): AsyncGenerator<Row[], void, void> {
    const chunkSize = toPositiveInteger('size', size, 1)
    await this.resolveDeferred()
    const query = this.toMQL()
    query.options.batchSize ??= chunkSize

    /**
     * The first batch is fetched here, so that the query is reported and its
     * errors are normalized
     */
    const { collection, operation, ...command } = query
    const cursor = await this.execute(operation, command, async () => {
      const opened = await this.openCursor(query)
      await opened.hasNext()
      return opened
    })
    let documents: Document[] = []

    try {
      for await (const document of cursor) {
        documents.push(document)
        if (documents.length === chunkSize) {
          yield await this.hydrate(documents)
          documents = []
        }
      }

      if (documents.length) {
        yield await this.hydrate(documents)
      }
    } finally {
      await cursor.close()
    }
  }

  /**
   * Yields the documents of a capped collection, and then waits for the new
   * ones. The loop ends when the signal is aborted, or when the server closes
   * the cursor, which happens when nothing matches yet.
   */
  async *tail({ signal }: { signal?: AbortSignal } = {}): AsyncGenerator<Row, void, void> {
    await this.resolveDeferred()
    if (this.requiresPipeline || this.sorts.length) {
      throw new errors.E_INVALID_MONGO_QUERY([
        '"tail" does not support sorting, relationships and searches',
      ])
    }

    const filter = this.toFilter()
    const options = { ...this.toMQL().options, tailable: true, awaitData: true }
    const cursor = this.client
      .collection(this.collectionName)
      .find(await this.client.seal(filter, true), { ...options, ...this.session })
    await this.execute('find', { filter, options }, async () => {})

    /**
     * Servers may take one second to interrupt the pending request, so we do not
     * wait for it
     */
    const aborted = Promise.withResolvers<null>()
    const abort = () => {
      aborted.resolve(null)
      cursor.close().catch(() => {})
    }
    signal?.addEventListener('abort', abort, { once: true })

    try {
      while (!signal?.aborted) {
        const next = cursor.next().catch((error) => {
          if (signal?.aborted) {
            return null
          }
          throw normalizeError(error)
        })

        const document = await Promise.race([next, aborted.promise])
        if (!document) {
          return
        }
        yield* await this.hydrate([document])
      }
    } finally {
      signal?.removeEventListener('abort', abort)
      await cursor.close()
    }
  }

  /**
   * Counts the matching documents, honoring "limit" and "offset"
   */
  async count(): Promise<number> {
    await this.resolveDeferred()

    if (this.filterRequiresPipeline || this.nearClause) {
      const [result] = await this.aggregateMatches([{ $count: 'total' }], true)
      return result?.total ?? 0
    }

    const filter = this.toFilter()
    const options = {
      ...this.readOptions(),
      ...(this.offsetValue && { skip: this.offsetValue }),
      ...(this.limitValue && { limit: this.limitValue }),
    }

    return this.execute('countDocuments', { filter, options }, async () =>
      this.client
        .collection(this.collectionName)
        .countDocuments(await this.client.seal(filter, true), { ...options, ...this.session })
    )
  }

  /**
   * Number of documents in the collection, according to its metadata. It is
   * fast, but it ignores the conditions of the query.
   */
  estimatedCount(): Promise<number> {
    return this.execute('estimatedDocumentCount', {}, () =>
      this.client.collection(this.collectionName).estimatedDocumentCount()
    )
  }

  /**
   * Executes stages on the matching documents
   */
  protected async aggregateMatches(stages: Document[], applyRange = false): Promise<Document[]> {
    await this.resolveDeferred()

    const pipeline = await this.client.adaptPipeline([
      ...this.matchStages(),
      ...(applyRange && this.offsetValue ? [{ $skip: this.offsetValue }] : []),
      ...(applyRange && this.limitValue ? [{ $limit: this.limitValue }] : []),
      ...stages,
    ])
    const options = this.readOptions()

    return this.execute('aggregate', { pipeline, options }, () =>
      this.client
        .collection(this.collectionName)
        .aggregate(pipeline, { ...options, ...this.session })
        .toArray()
    )
  }

  async #accumulate(operator: string, field: string): Promise<any> {
    const value = { [operator]: `$${this.resolveField(field)}` }
    const [result] = await this.aggregateMatches([{ $group: { _id: null, value } }])
    return result?.value ?? null
  }

  /**
   * The type of the result is the one of the database, like Decimal128
   */
  async sum<Value = number>(field: string): Promise<Value> {
    return (await this.#accumulate('$sum', field)) ?? 0
  }

  avg<Value = number>(field: string): Promise<Value | null> {
    return this.#accumulate('$avg', field)
  }

  min<Value = unknown>(field: string): Promise<Value | null> {
    return this.#accumulate('$min', field)
  }

  max<Value = unknown>(field: string): Promise<Value | null> {
    return this.#accumulate('$max', field)
  }

  /**
   * Distinct values of a field. The items of arrays are separate values.
   */
  async distinct<Value = unknown>(field: string): Promise<Value[]> {
    const path = this.resolveField(field)
    await this.resolveDeferred()

    if (this.filterRequiresPipeline || this.nearClause) {
      const rows = await this.aggregateMatches([
        { $unwind: `$${path}` },
        { $group: { _id: `$${path}` } },
      ])
      return rows.map((row) => row._id)
    }

    const filter = this.toFilter()
    const options = pickOptions(this.readOptions(), [
      'collation',
      'comment',
      'maxTimeMS',
      'readPreference',
      'readConcern',
    ])

    return this.execute('distinct', { field: path, filter, options }, async () =>
      this.client
        .collection(this.collectionName)
        .distinct(path, await this.client.seal(filter, true), { ...options, ...this.session })
    )
  }

  protected createPaginator(total: number, perPage: number, page: number, rows: Row[]) {
    return new SimplePaginator<Row>(total, perPage, page, rows)
  }

  async paginate(page: number, perPage: number = 20): Promise<SimplePaginator<Row>> {
    const pageNumber = toPositiveInteger('page', page, 1)
    const size = toPositiveInteger('perPage', perPage, 1)
    const total = await this.clone().clearLimit().clearOffset().count()
    const rows = total > 0 ? await this.clone().forPage(pageNumber, size).exec() : []

    return this.createPaginator(total, size, pageNumber, rows)
  }

  /**
   * Pagination that stays fast on large collections. It remembers the last row,
   * instead of skipping the previous ones. The fields used for sorting must
   * have a value in every document.
   */
  async cursorPaginate(perPage: number, cursor?: string | null): Promise<CursorPage<Row>> {
    const size = toPositiveInteger('perPage', perPage, 1)
    const query = this.clone().clearOffset()

    if (!query.sorts.some(([field]) => field === '_id')) {
      query.sorts.push(['_id', 1])
    }
    if (
      query.sorts.some(
        ([field, direction]) => typeof direction !== 'number' || this.computedFields.includes(field)
      )
    ) {
      throw new errors.E_INVALID_MONGO_QUERY([
        'Cursor pagination only supports sorting by the fields of the document',
      ])
    }

    /**
     * The fields used for sorting are needed to create the next cursor
     */
    const { isInclusive } = query
    for (const [field] of query.sorts) {
      if (isInclusive) {
        query.projection[field] = 1
      } else {
        delete query.projection[field]
      }
    }

    if (cursor) {
      query.addAfterCursor(QueryBuilder.#decodeCursor(cursor, query.sorts.length))
    }

    const documents = await query.limit(size + 1).fetchDocuments()
    const hasMorePages = documents.length > size
    const page = documents.slice(0, size)

    return {
      data: await this.hydrate(page),
      meta: {
        perPage: size,
        hasMorePages,
        nextCursor: hasMorePages ? query.#encodeCursor(page.at(-1)!) : null,
      },
    }
  }

  /**
   * Keeps the documents placed after the given values
   */
  protected addAfterCursor(values: unknown[]) {
    const alternatives = this.sorts.map(([field, direction], index) => ({
      ...Object.fromEntries(
        this.sorts
          .slice(0, index)
          .map(([previous], position) => [previous, { $eq: values[position] }])
      ),
      [field]: { [direction === 1 ? '$gt' : '$lt']: values[index] },
    }))

    this.constraints.push({ $or: alternatives })
  }

  #encodeCursor(document: Document): string {
    const values = this.sorts.map(([field]) => {
      const value = field.split('.').reduce<any>((result, key) => result?.[key], document)
      if (value === undefined || value === null) {
        throw new errors.E_INVALID_MONGO_QUERY([
          `Cursor pagination requires a value for "${field}" in every document`,
        ])
      }
      return value
    })

    return Buffer.from(BSON.EJSON.stringify(values, { relaxed: false })).toString('base64url')
  }

  static #decodeCursor(cursor: string, length: number): unknown[] {
    try {
      const values = BSON.EJSON.parse(Buffer.from(cursor, 'base64url').toString(), {
        relaxed: true,
      })
      if (Array.isArray(values) && values.length === length) {
        return values
      }
    } catch {}

    throw new errors.E_INVALID_CURSOR()
  }

  /**
   * Execution plan of the query
   */
  async explain(
    verbosity: 'queryPlanner' | 'executionStats' | 'allPlansExecution' = 'queryPlanner'
  ): Promise<Document> {
    await this.resolveDeferred()
    const cursor = await this.openCursor(this.toMQL())
    return cursor.explain(verbosity)
  }

  insert(document: Document): Promise<InsertOneResult> {
    const options = pickOptions(this.queryOptions, ['comment', 'writeConcern'])
    return this.execute('insertOne', { document, options }, async () =>
      this.client
        .collection(this.collectionName)
        .insertOne(await this.client.seal(document), { ...options, ...this.session })
    )
  }

  /**
   * An unordered insert continues when one of the documents is rejected
   */
  insertMany(
    documents: Document[],
    { ordered = true }: { ordered?: boolean } = {}
  ): Promise<InsertManyResult> {
    const options = { ...pickOptions(this.queryOptions, ['comment', 'writeConcern']), ordered }
    return this.execute('insertMany', { documents, options }, async () =>
      this.client
        .collection(this.collectionName)
        .insertMany(await this.client.seal(documents), { ...options, ...this.session })
    )
  }

  /**
   * Sends many writes at once. The operations are the ones of the driver.
   */
  bulkWrite(
    operations: AnyBulkWriteOperation[],
    options: BulkWriteOptions = {}
  ): Promise<BulkWriteResult> {
    return this.execute('bulkWrite', { operations, options }, async () =>
      this.client
        .collection(this.collectionName)
        .bulkWrite(await this.client.sealOperations(operations), { ...options, ...this.session })
    )
  }

  /**
   * Sends many writes at once, using the conditions and the update operators of
   * the query builder.
   */
  bulk(callback: (bulk: BulkBuilder) => void, options: BulkOptions = {}): Promise<BulkWriteResult> {
    const builder = new BulkBuilder(this.resolver, (values) => toBsonValue(values) as Document)
    callback(builder)
    return this.bulkWrite(builder.toOperations(), options)
  }

  /**
   * Filter for a write operation. Writes can not evaluate relationships, so the
   * ids are fetched first in this case.
   */
  protected async writeFilter(): Promise<Document> {
    await this.resolveDeferred()

    if (!this.filterRequiresPipeline) {
      return this.toFilter()
    }

    const documents = await this.aggregateMatches([{ $project: { _id: 1 } }])
    return { _id: { $in: documents.map((document) => document._id) } }
  }

  #ensureNoRange(method: string) {
    if (this.sorts.length || this.limitValue !== undefined || this.offsetValue !== undefined) {
      throw new errors.E_INVALID_MONGO_QUERY([
        `"${method}" does not support "orderBy", "limit" and "offset". Use "findOneAnd${method.startsWith('delete') ? 'Delete' : 'Update'}" to pick a single document`,
      ])
    }
  }

  protected buildUpdate(input: UpdateInput) {
    const builder = new UpdateBuilder(this.resolver)
    if (typeof input === 'function') {
      input(builder)
    } else {
      builder.set(input)
    }

    return builder.toUpdate()
  }

  async #update(
    operation: 'updateOne' | 'updateMany',
    input: UpdateInput | Document[],
    extraOptions: Document = {}
  ): Promise<UpdateResult> {
    this.#ensureNoRange(operation)

    const { update, arrayFilters } = Array.isArray(input)
      ? { update: input }
      : this.buildUpdate(input)
    const filter = await this.writeFilter()
    const options = {
      ...this.writeOptions(),
      ...(arrayFilters && { arrayFilters }),
      ...extraOptions,
    }

    return this.execute(operation, { filter, update, options }, async () =>
      this.client
        .collection(this.collectionName)
        [operation](await this.client.seal(filter, true), await this.client.seal(update), {
          ...options,
          ...this.session,
        })
    )
  }

  /**
   * Updates all the matching documents
   */
  update(field: string, value: unknown): Promise<UpdateResult>
  update(input: UpdateInput): Promise<UpdateResult>
  update(input: string | UpdateInput, value?: unknown): Promise<UpdateResult> {
    return this.#update('updateMany', typeof input === 'string' ? { [input]: value } : input)
  }

  /**
   * Updates the first matching document
   */
  updateOne(input: UpdateInput): Promise<UpdateResult> {
    return this.#update('updateOne', input)
  }

  /**
   * Updates the first matching document, or creates it
   */
  upsert(input: UpdateInput): Promise<UpdateResult> {
    return this.#update('updateOne', input, { upsert: true })
  }

  /**
   * Updates all the matching documents with an aggregation pipeline, so the new
   * values can use the current ones. Field names are the ones of the database.
   */
  updatePipeline(stages: Document[]): Promise<UpdateResult> {
    return this.#update('updateMany', stages)
  }

  increment(field: string, by: number = 1): Promise<UpdateResult> {
    return this.update((update) => update.increment(field, by))
  }

  decrement(field: string, by: number = 1): Promise<UpdateResult> {
    return this.update((update) => update.decrement(field, by))
  }

  /**
   * Deletes all the matching documents
   */
  async delete(): Promise<DeleteResult> {
    this.#ensureNoRange('delete')
    const filter = await this.writeFilter()
    const options = this.writeOptions()

    return this.execute('deleteMany', { filter, options }, async () =>
      this.client
        .collection(this.collectionName)
        .deleteMany(await this.client.seal(filter, true), { ...options, ...this.session })
    )
  }

  async #findOneAnd(
    operation: 'findOneAndUpdate' | 'findOneAndReplace' | 'findOneAndDelete',
    payload: Document | undefined,
    extraOptions: Document
  ): Promise<Row | null> {
    if (this.offsetValue) {
      throw new errors.E_INVALID_MONGO_QUERY([`"${operation}" does not support "offset"`])
    }

    const filter = await this.writeFilter()
    const options: Document = {
      ...this.writeOptions(),
      ...(Object.keys(this.projection).length && { projection: this.projection }),
      ...(this.sorts.length && { sort: Object.fromEntries(this.sorts) }),
      ...extraOptions,
    }

    const command = { filter, ...(payload && { payload }), options }
    const document = await this.execute<Document | null>(operation, command, async () => {
      const sealed = await this.client.seal(filter, true)
      const sealedPayload = await this.client.seal(payload!)
      const collection = this.client.collection(this.collectionName)
      const driverOptions = { ...options, ...this.session, includeResultMetadata: false as const }

      switch (operation) {
        case 'findOneAndUpdate':
          return collection.findOneAndUpdate(sealed, sealedPayload, driverOptions)
        case 'findOneAndReplace':
          return collection.findOneAndReplace(sealed, sealedPayload, driverOptions)
        case 'findOneAndDelete':
          return collection.findOneAndDelete(sealed, driverOptions)
      }
    })

    if (!document) {
      return null
    }

    const [row] = await this.hydrate([document])
    return row
  }

  /**
   * Updates a document and returns it in a single operation. The result is the
   * updated document, unless "returnDocument" is "before".
   */
  findOneAndUpdate(
    input: UpdateInput,
    options: { upsert?: boolean; returnDocument?: 'before' | 'after' } = {}
  ): Promise<Row | null> {
    const { update, arrayFilters } = this.buildUpdate(input)
    return this.#findOneAnd('findOneAndUpdate', update, {
      returnDocument: 'after',
      ...(arrayFilters && { arrayFilters }),
      ...options,
    })
  }

  /**
   * Replaces a document. Field names are the ones of the database.
   */
  findOneAndReplace(
    replacement: Document,
    options: { upsert?: boolean; returnDocument?: 'before' | 'after' } = {}
  ): Promise<Row | null> {
    return this.#findOneAnd('findOneAndReplace', replacement, {
      returnDocument: 'after',
      ...options,
    })
  }

  /**
   * Deletes a document and returns it
   */
  findOneAndDelete(): Promise<Row | null> {
    return this.#findOneAnd('findOneAndDelete', undefined, {})
  }
}
