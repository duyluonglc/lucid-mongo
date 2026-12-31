import type { Document } from 'mongodb'

import * as errors from '../errors.ts'
import { GeneratedStages } from './generated/stages.ts'
import type { QueryClient } from '../client/query_client.ts'
import { FilterBuilder, rawResolver, toBsonValue } from '../query/filter_builder.ts'
import type { CompiledQuery, FieldResolver, QueryOptions } from '../types/query.ts'

/**
 * Adds the stages of a sub pipeline
 */
export type PipelineCallback = (pipeline: PipelineBuilder) => void

/**
 * A list of stages, or a callback that builds it
 */
export type PipelineInput = Document[] | PipelineCallback

export interface PipelineBuilderOptions {
  /**
   * Name of the model, for the "mongo:query" event
   */
  modelName?: string

  /**
   * Stages that load a relationship of the model
   */
  lookupRelation?: (name: string, as: string) => Document[]
}

const DRIVER_OPTIONS = [
  'collation',
  'hint',
  'comment',
  'maxTimeMS',
  'readPreference',
  'readConcern',
  'writeConcern',
  'allowDiskUse',
  'batchSize',
  'let',
] as const

/**
 * Builds and executes an aggregation pipeline. The pipeline is executed by
 * "exec" or by awaiting the builder. The documents are returned as they are
 * stored in the database.
 *
 * Without a collection, the pipeline runs on the database, for the stages like
 * "$documents".
 */
export class PipelineBuilder<Row = Document> extends GeneratedStages implements PromiseLike<Row[]> {
  #stages: Document[] = []
  #options: QueryOptions = {}
  #debug?: boolean
  #resolver: FieldResolver
  #settings: PipelineBuilderOptions

  constructor(
    readonly client: QueryClient,
    readonly collectionName: string | null,
    resolver: FieldResolver = rawResolver,
    options: PipelineBuilderOptions = {}
  ) {
    super()
    this.#resolver = resolver
    this.#settings = options
  }

  protected addStage(stage: Document): this {
    this.#stages.push(toBsonValue(stage) as Document)
    return this
  }

  #compile(
    input: PipelineInput,
    collection: string | null,
    resolver: FieldResolver = rawResolver,
    options?: PipelineBuilderOptions
  ): Document[] {
    if (typeof input !== 'function') {
      return input
    }

    const pipeline = new PipelineBuilder(this.client, collection, resolver, options)
    input(pipeline)
    return pipeline.toPipeline()
  }

  /**
   * Filters with the methods of the query builder. A filter given as an object
   * is used as it is, so never give it unvalidated user input.
   */
  override match(filter: Document | ((query: FilterBuilder) => void)): this {
    if (typeof filter !== 'function') {
      return super.match(filter)
    }

    const query = new FilterBuilder(this.#resolver)
    filter(query)
    return super.match(query.toFilter())
  }

  override lookup(options: {
    from?: string
    localField?: string
    foreignField?: string
    let?: Document
    pipeline?: PipelineInput
    as: string
  }): this {
    const { pipeline, ...lookup } = options
    return super.lookup({
      ...lookup,
      pipeline: pipeline && this.#compile(pipeline, options.from ?? null),
    })
  }

  override unionWith(options: { coll: string; pipeline?: PipelineInput }): this {
    const { pipeline, coll } = options
    return super.unionWith({ coll, pipeline: pipeline && this.#compile(pipeline, coll) })
  }

  override facet(facets: Record<string, PipelineInput>): this {
    return super.facet(
      Object.fromEntries(
        Object.entries(facets).map(([name, input]) => [
          name,
          this.#compile(input, this.collectionName, this.#resolver, this.#settings),
        ])
      )
    )
  }

  override sample(size: number | { size: number }): this {
    return super.sample(typeof size === 'number' ? { size } : size)
  }

  /**
   * Joins a relationship of the model
   */
  lookupRelation(name: string, as: string = name): this {
    if (!this.#settings.lookupRelation) {
      throw new errors.E_INVALID_MONGO_QUERY([
        `"lookupRelation" is only available on the pipeline of a model`,
      ])
    }

    return this.raw(...this.#settings.lookupRelation(name, as))
  }

  /**
   * Adds stages as they are. Never give it unvalidated user input.
   */
  raw(...stages: Document[]): this {
    stages.forEach((stage) => this.addStage(stage))
    return this
  }

  /**
   * Changes the type of the rows
   */
  as<T>(): PipelineBuilder<T> {
    return this as unknown as PipelineBuilder<T>
  }

  clone(): PipelineBuilder<Row> {
    const clone = new PipelineBuilder<Row>(
      this.client,
      this.collectionName,
      this.#resolver,
      this.#settings
    )
    clone.#stages = [...this.#stages]
    clone.#options = { ...this.#options }
    clone.#debug = this.#debug
    return clone
  }

  /**
   * Merges options forwarded to the driver
   */
  options(options: QueryOptions): this {
    Object.assign(this.#options, options)
    return this
  }

  /**
   * Emits the "mongo:query" event for this pipeline
   */
  debug(debug: boolean = true): this {
    this.#debug = debug
    return this
  }

  toPipeline(): Document[] {
    return [...this.#stages]
  }

  /**
   * The command as it is sent to the database. The collection is empty when the
   * pipeline runs on the database.
   */
  toMQL(): Extract<CompiledQuery, { operation: 'aggregate' }> {
    const options = Object.fromEntries(
      DRIVER_OPTIONS.filter((name) => this.#options[name] !== undefined).map((name) => [
        name,
        this.#options[name],
      ])
    )

    return {
      collection: this.collectionName ?? '',
      operation: 'aggregate',
      pipeline: this.toPipeline(),
      options,
    }
  }

  /**
   * Whether the pipeline writes its results with "$out" or "$merge"
   */
  get #writes() {
    const last = this.#stages.at(-1)
    return last !== undefined && ('$out' in last || '$merge' in last)
  }

  async #prepare() {
    const { collection, pipeline, options } = this.toMQL()
    const command = { pipeline: await this.client.adaptPipeline(pipeline), options }
    const session = this.client.session && { session: this.client.session }
    const target = collection ? this.client.collection(collection) : this.client.db

    return {
      command,
      open: () => target.aggregate(command.pipeline, { ...options, ...session }),
    }
  }

  #execute<Result>(command: Document, operation: string, callback: () => Promise<Result>) {
    return this.client.execute(
      {
        collection: this.collectionName ?? '',
        operation,
        command,
        model: this.#settings.modelName,
        debug: this.#debug,
      },
      callback
    )
  }

  async exec(): Promise<Row[]> {
    const { command, open } = await this.#prepare()
    return this.#execute(command, 'aggregate', () => open().toArray() as Promise<Row[]>)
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
    /**
     * No stage can follow "$out" and "$merge"
     */
    const pipeline = this.#writes ? this : this.clone().limit(1)
    const [row] = await pipeline.exec()
    return row ?? null
  }

  /**
   * Yields the rows one by one, without loading all of them in memory
   */
  async *cursor(): AsyncGenerator<Row, void, void> {
    const { command, open } = await this.#prepare()

    /**
     * The first batch is fetched here, so the query is reported and its errors
     * are normalized
     */
    const cursor = await this.#execute(command, 'aggregate', async () => {
      const opened = open()
      await opened.hasNext()
      return opened
    })

    try {
      for await (const document of cursor) {
        yield document as Row
      }
    } finally {
      await cursor.close()
    }
  }

  async explain(
    verbosity: 'queryPlanner' | 'executionStats' | 'allPlansExecution' = 'queryPlanner'
  ): Promise<Document> {
    const { command, open } = await this.#prepare()
    return this.#execute({ ...command, verbosity }, 'explain', () => open().explain(verbosity))
  }
}
