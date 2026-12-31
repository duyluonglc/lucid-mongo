import type { BulkWriteResult, Document } from 'mongodb'

import * as errors from '../errors.ts'
import { Preloader } from './preloader.ts'
import type { SortDirection } from '../types/query.ts'
import { ModelPaginator } from './model_paginator.ts'
import { BulkBuilder, type BulkOptions } from '../query/bulk_builder.ts'
import { QueryBuilder } from '../query/query_builder.ts'
import type { QueryClient } from '../client/query_client.ts'
import type { ModelClass, RelationNames } from '../types/model.ts'
import type { RelatedQuery } from '../types/relations.ts'
import type { RelationCallback } from './relations/relation.ts'

type CountOperator = '=' | '!=' | '<>' | '>' | '>=' | '<' | '<='

/**
 * Callback that receives the query of a relationship. The type is known when
 * the name does not go through other models.
 */
type RelatedCallback<Row, Name> = Name extends keyof Row
  ? (query: RelatedQuery<Row[Name]>) => void
  : RelationCallback

type RelationPath<Row> = RelationNames<Row> | `${string}.${string}`

const COUNT_OPERATORS: Record<CountOperator, string> = {
  '=': '$eq',
  '!=': '$ne',
  '<>': '$ne',
  '>': '$gt',
  '>=': '$gte',
  '<': '$lt',
  '<=': '$lte',
}

/**
 * Query scopes declared by a model
 */
export type ExtractScopes<Model> = {
  [Name in keyof Model as Model[Name] extends QueryScope<any> ? Name : never]: Model[Name] extends (
    query: any,
    ...args: infer Args
  ) => void
    ? (...args: Args) => ExtractScopes<Model>
    : never
}

export type QueryScope<Callback extends (query: any, ...args: any[]) => void> = Callback & {
  readonly isQueryScope: true
}

/**
 * Query builder that returns instances of a model
 */
export class ModelQueryBuilder<
  Model extends ModelClass,
  Row = InstanceType<Model>,
> extends QueryBuilder<Row> {
  #preloader: Preloader
  #isPojo = false
  #skipHooks = false
  #transformers: ((row: Row) => void)[] = []
  #group: { limit?: number; orderBy?: [field: string, direction: SortDirection] } = {}

  constructor(
    client: QueryClient,
    readonly model: Model
  ) {
    super(client, model.collection, model.$resolver)
    this.modelName = model.name
    this.#preloader = new Preloader(model)
  }

  protected override newInstance(): this {
    return new ModelQueryBuilder<Model, Row>(this.client, this.model) as this
  }

  override clone(): this {
    const clone = super.clone()
    clone.#preloader = this.#preloader.clone()
    clone.#isPojo = this.#isPojo
    clone.#skipHooks = this.#skipHooks
    clone.#transformers = [...this.#transformers]
    clone.#group = { ...this.#group }
    return clone
  }

  /**
   * The shard key is always fetched, since it is needed to save the models
   */
  override select(...fields: (string | string[])[]): this {
    super.select(...fields)
    if (this.isInclusive) {
      super.select(...[this.model.shardKey ?? []].flat())
    }
    return this
  }

  /**
   * Applies the scopes of the model
   */
  withScopes(callback: (scopes: ExtractScopes<Model>) => void): this {
    const scopes = new Proxy({} as ExtractScopes<Model>, {
      get: (_, name) => {
        const scope = (this.model as any)[name]
        if (typeof scope !== 'function' || !scope.isQueryScope) {
          throw new errors.E_INVALID_MODEL([
            `"${String(name)}" is not a query scope of "${this.model.name}"`,
          ])
        }

        return (...args: unknown[]) => {
          scope.call(this.model, this, ...args)
          return scopes
        }
      },
    })

    callback(scopes)
    return this
  }

  apply(callback: (scopes: ExtractScopes<Model>) => void): this {
    return this.withScopes(callback)
  }

  /**
   * Returns the documents as they are stored, instead of instances
   */
  pojo<Result = Document>(): ModelQueryBuilder<Model, Result> {
    this.#isPojo = true
    return this as any
  }

  /**
   * Calls the callback with every fetched row
   */
  rowTransformer(callback: (row: Row) => void): this {
    this.#transformers.push(callback)
    return this
  }

  /**
   * Loads a relationship of the fetched models. Use a path to go through
   * embedded documents and other relationships.
   */
  preload<Name extends RelationPath<Row>>(name: Name, callback?: RelatedCallback<Row, Name>): this {
    this.#preloader.load(name, callback as RelationCallback)
    return this
  }

  /**
   * Limits the number of models preloaded for each owner. Use it within the
   * callback of "preload".
   */
  groupLimit(limit: number): this {
    this.#group.limit = limit
    return this
  }

  /**
   * Order used to pick the models of "groupLimit"
   */
  groupOrderBy(field: string, direction: SortDirection = 'asc'): this {
    this.#group.orderBy = [field, direction]
    return this
  }

  /**
   * Adds the documents of a relationship to the field "as"
   */
  #lookup(name: string, as: string, stages: Document[], callback?: RelationCallback): Document[] {
    const relation = this.model.$getRelation(name)
    if (relation.type === 'morphTo') {
      return relation.lookup(as, [])
    }

    const query = relation.newQuery(this.client, callback)
    return relation.lookup(as, [...query.toPipeline(), ...stages])
  }

  #whereRelation(
    boolean: 'and' | 'or',
    name: string,
    callback: RelationCallback | undefined,
    operator: CountOperator,
    count: number
  ): this {
    const [first, ...rest] = name.split('.')
    if (rest.length) {
      return this.#whereRelation(
        boolean,
        first,
        (query) => query.#whereRelation('and', rest.join('.'), callback, operator, count),
        '>=',
        1
      )
    }

    if (!Object.hasOwn(COUNT_OPERATORS, operator)) {
      throw new errors.E_INVALID_MONGO_QUERY([`Unknown operator "${operator}"`])
    }

    const as = `__related_${this.lookups.fields.length}`
    const checksExistence = (operator === '>=' && count === 1) || (operator === '<' && count === 1)

    this.lookups.fields.push(as)
    this.lookups.stages.push(
      ...this.#lookup(
        name,
        as,
        [...(checksExistence ? [{ $limit: 1 }] : []), { $project: { _id: 1 } }],
        callback
      )
    )

    const filter = checksExistence
      ? { [`${as}.0`]: { $exists: operator === '>=' } }
      : { $expr: { [COUNT_OPERATORS[operator]]: [{ $size: `$${as}` }, count] } }
    return this.addClause(boolean, filter, false, true)
  }

  /**
   * Matches the models by their number of related models
   */
  has(name: RelationPath<Row>, operator: CountOperator = '>=', count: number = 1): this {
    return this.#whereRelation('and', name, undefined, operator, count)
  }

  andHas(name: RelationPath<Row>, operator: CountOperator = '>=', count: number = 1): this {
    return this.has(name, operator, count)
  }

  orHas(name: RelationPath<Row>, operator: CountOperator = '>=', count: number = 1): this {
    return this.#whereRelation('or', name, undefined, operator, count)
  }

  doesntHave(name: RelationPath<Row>): this {
    return this.whereDoesntHave(name)
  }

  andDoesntHave(name: RelationPath<Row>): this {
    return this.whereDoesntHave(name)
  }

  orDoesntHave(name: RelationPath<Row>): this {
    return this.orWhereDoesntHave(name)
  }

  /**
   * Matches the models by their number of related models, counting the ones that
   * satisfy the conditions of the callback.
   */
  whereHas<Name extends RelationPath<Row>>(
    name: Name,
    callback?: RelatedCallback<Row, Name>,
    operator: CountOperator = '>=',
    count: number = 1
  ): this {
    return this.#whereRelation('and', name, callback as RelationCallback, operator, count)
  }

  andWhereHas<Name extends RelationPath<Row>>(
    name: Name,
    callback?: RelatedCallback<Row, Name>,
    operator?: CountOperator,
    count?: number
  ): this {
    return this.whereHas(name, callback, operator, count)
  }

  orWhereHas<Name extends RelationPath<Row>>(
    name: Name,
    callback?: RelatedCallback<Row, Name>,
    operator: CountOperator = '>=',
    count: number = 1
  ): this {
    return this.#whereRelation('or', name, callback as RelationCallback, operator, count)
  }

  /**
   * With a path like "posts.comments", matches the models without any post that
   * has comments.
   */
  whereDoesntHave<Name extends RelationPath<Row>>(
    name: Name,
    callback?: RelatedCallback<Row, Name>
  ): this {
    return this.#whereMissing('and', name, callback as RelationCallback)
  }

  andWhereDoesntHave<Name extends RelationPath<Row>>(
    name: Name,
    callback?: RelatedCallback<Row, Name>
  ): this {
    return this.whereDoesntHave(name, callback)
  }

  orWhereDoesntHave<Name extends RelationPath<Row>>(
    name: Name,
    callback?: RelatedCallback<Row, Name>
  ): this {
    return this.#whereMissing('or', name, callback as RelationCallback)
  }

  #whereMissing(boolean: 'and' | 'or', name: string, callback?: RelationCallback): this {
    const [first, ...rest] = name.split('.')
    const nested: RelationCallback | undefined = rest.length
      ? (query) => query.#whereRelation('and', rest.join('.'), callback, '>=', 1)
      : callback

    return this.#whereRelation(boolean, first, nested, '<', 1)
  }

  #withAggregate(
    name: string,
    alias: string,
    group: Document,
    fallback: unknown,
    callback?: RelationCallback
  ): this {
    this.computedStages.push(
      ...this.#lookup(name, alias, [{ $group: { _id: null, value: group } }], callback),
      { $set: { [alias]: { $ifNull: [{ $arrayElemAt: [`$${alias}.value`, 0] }, fallback] } } }
    )
    this.computedFields.push(alias)
    return this
  }

  #relatedField(name: string, field: string): string {
    return `$${this.model.$getRelation(name).relatedModel().$resolver.field(field)}`
  }

  /**
   * Adds the number of related models to "$extras"
   */
  withCount<Name extends RelationNames<Row>>(
    name: Name,
    callback?: RelatedCallback<Row, Name>,
    alias: string = `${name}_count`
  ): this {
    return this.#withAggregate(name, alias, { $sum: 1 }, 0, callback as RelationCallback)
  }

  /**
   * Adds the sum of a field of the related models to "$extras"
   */
  withSum<Name extends RelationNames<Row>>(
    name: Name,
    field: string,
    callback?: RelatedCallback<Row, Name>,
    alias: string = `${name}_sum_${field}`
  ): this {
    const value = { $sum: this.#relatedField(name, field) }
    return this.#withAggregate(name, alias, value, 0, callback as RelationCallback)
  }

  withAvg<Name extends RelationNames<Row>>(
    name: Name,
    field: string,
    callback?: RelatedCallback<Row, Name>,
    alias: string = `${name}_avg_${field}`
  ): this {
    const value = { $avg: this.#relatedField(name, field) }
    return this.#withAggregate(name, alias, value, null, callback as RelationCallback)
  }

  withMin<Name extends RelationNames<Row>>(
    name: Name,
    field: string,
    callback?: RelatedCallback<Row, Name>,
    alias: string = `${name}_min_${field}`
  ): this {
    const value = { $min: this.#relatedField(name, field) }
    return this.#withAggregate(name, alias, value, null, callback as RelationCallback)
  }

  withMax<Name extends RelationNames<Row>>(
    name: Name,
    field: string,
    callback?: RelatedCallback<Row, Name>,
    alias: string = `${name}_max_${field}`
  ): this {
    const value = { $max: this.#relatedField(name, field) }
    return this.#withAggregate(name, alias, value, null, callback as RelationCallback)
  }

  /**
   * Sends many writes at once. Inserted models get their default values and
   * timestamps, but the hooks are not called.
   */
  override bulk(
    callback: (bulk: BulkBuilder) => void,
    options: BulkOptions = {}
  ): Promise<BulkWriteResult> {
    const builder = new BulkBuilder(this.resolver, (values) => {
      const model = this.model.$newUp(values)
      model.$applyDefaults()
      model.$prepareForInsert()
      return model.$toDocument()
    })

    callback(builder)
    return this.bulkWrite(builder.toOperations(), options)
  }

  protected override async hydrate(documents: Document[]): Promise<Row[]> {
    const rows = this.#isPojo
      ? (documents as Row[])
      : (documents.map((document) =>
          this.model.$createFromDocument(document, { client: this.client })
        ) as Row[])

    for (const transformer of this.#transformers) {
      rows.forEach((row) => transformer(row))
    }
    if (!this.#isPojo && rows.length && !this.#preloader.isEmpty) {
      await this.#preloader.process(rows as any[], this.client)
    }

    return rows
  }

  get #runsHooks() {
    return !this.#skipHooks && !this.#isPojo
  }

  override async exec(): Promise<Row[]> {
    if (!this.#runsHooks) {
      return super.exec()
    }

    await this.model.$hooks.runner('before:fetch').run(this)
    const rows = await super.exec()
    await this.model.$hooks.runner('after:fetch').run(rows)
    return rows
  }

  override async first(): Promise<Row | null> {
    if (!this.#runsHooks) {
      return super.first()
    }

    await this.model.$hooks.runner('before:find').run(this)
    const row = await super.first()
    if (row) {
      await this.model.$hooks.runner('after:find').run(row)
    }
    return row
  }

  protected override createPaginator(total: number, perPage: number, page: number, rows: Row[]) {
    const paginator = new ModelPaginator<Row>(total, perPage, page, rows)
    paginator.metaKeys = this.model.namingStrategy.paginationMetaKeys()
    return paginator
  }

  override async paginate(page: number, perPage: number = 20): Promise<ModelPaginator<Row>> {
    const query = this.clone()
    const runsHooks = this.#runsHooks

    if (runsHooks) {
      await this.model.$hooks.runner('before:paginate').run(query)
    }

    query.#skipHooks = true
    const paginator = (await query.#paginate(page, perPage)) as ModelPaginator<Row>

    if (runsHooks) {
      await this.model.$hooks.runner('after:paginate').run(paginator)
    }
    return paginator
  }

  #paginate(page: number, perPage: number) {
    return super.paginate(page, perPage)
  }

  /**
   * The methods below are used by the relationships
   */

  /**
   * Adds a filter that applies to the whole query. A function is called when the
   * query is executed.
   */
  $constrain(filter: Document | (() => Promise<Document>)): this {
    if (typeof filter === 'function') {
      this.deferred.push(filter as () => Promise<Document>)
    } else {
      this.constraints.push(filter)
    }
    return this
  }

  /**
   * Makes sure that a field is fetched, even when it has not been selected
   */
  $ensureSelected(columnName: string): this {
    if (this.projection[columnName] === 0) {
      delete this.projection[columnName]
    } else if (this.isInclusive && columnName !== '_id') {
      this.projection[columnName] = 1
    }
    return this
  }

  get $hasOrder(): boolean {
    return this.sorts.length > 0
  }

  get $groupLimit(): number | undefined {
    return this.#group.limit
  }

  /**
   * Sorts by the order of the groups, when the groups are limited in memory
   */
  $useGroupOrder(): this {
    if (this.#group.orderBy) {
      this.clearOrder().orderBy(...this.#group.orderBy)
    }
    return this
  }

  /**
   * Limits the documents of each group in the database. Returns false when the
   * server does not support it, before MongoDB 5.
   */
  async $applyGroupLimit(partitionBy: string): Promise<boolean> {
    const { limit, orderBy } = this.#group
    if (!limit) {
      return true
    }

    const [major] = await this.client.connection.serverVersion()
    if (major < 5) {
      this.$useGroupOrder()
      return false
    }

    const sortBy = orderBy
      ? { [this.resolveField(orderBy[0])]: orderBy[1] === 'desc' ? -1 : 1 }
      : this.sorts.length
        ? Object.fromEntries(this.sorts)
        : { _id: 1 }

    this.groupStages.push(
      {
        $setWindowFields: {
          partitionBy: `$${partitionBy}`,
          sortBy,
          output: { __position: { $documentNumber: {} } },
        },
      },
      { $match: { __position: { $lte: limit } } },
      { $unset: '__position' }
    )
    if (!this.sorts.length) {
      this.sorts = Object.entries(sortBy) as typeof this.sorts
    }
    return true
  }

  $toPipeline(): Document[] {
    return this.toPipeline()
  }

  $fetch(): Promise<Document[]> {
    return this.fetchDocuments()
  }

  $hydrate(documents: Document[]): Promise<Row[]> {
    return this.hydrate(documents)
  }
}
