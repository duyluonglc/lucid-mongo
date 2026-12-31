import type { ChangeStream, ChangeStreamOptions, Document, ResumeToken, Timestamp } from 'mongodb'

import { FilterBuilder } from '../query/filter_builder.ts'
import type { FieldResolver } from '../types/query.ts'
import type { ModelClass, ModelOptions } from '../types/model.ts'

export type ChangeOperation =
  'insert' | 'update' | 'replace' | 'delete' | 'drop' | 'rename' | 'dropDatabase' | 'invalidate'

export interface WatchOptions extends ModelOptions {
  /**
   * Operations to receive. Defaults to the ones that change documents
   */
  operations?: ChangeOperation[]

  /**
   * Conditions on the document. Deleted documents never match, since their
   * content is not known.
   */
  where?: (query: FilterBuilder) => void

  /**
   * How to get the document of an update. Defaults to "updateLookup", which
   * fetches its current version
   */
  fullDocument?: ChangeStreamOptions['fullDocument']

  /**
   * Fetch the document as it was before the change. Needs a collection with the
   * "changeStreamPreAndPostImages" option, and MongoDB 6
   */
  fullDocumentBeforeChange?: ChangeStreamOptions['fullDocumentBeforeChange']

  /**
   * Continue after the given change
   */
  resumeAfter?: ResumeToken
  startAfter?: ResumeToken
  startAtOperationTime?: Timestamp
  batchSize?: number
  maxAwaitTimeMS?: number
}

export interface ModelChange<Row> {
  operation: ChangeOperation

  /**
   * Primary key of the document
   */
  id: unknown

  /**
   * The model after the change. It is null for deleted documents
   */
  model: Row | null

  /**
   * The model before the change, when "fullDocumentBeforeChange" is used
   */
  before: Row | null

  /**
   * Fields changed by an update, with the names of the database
   */
  updatedFields: Document
  removedFields: string[]

  /**
   * Store it to continue after this change
   */
  resumeToken: ResumeToken
  raw: Document
}

function prefixedResolver(resolver: FieldResolver, prefix: string): FieldResolver {
  return {
    field: (path) => `${prefix}.${resolver.field(path)}`,
    value: (path, value) => resolver.value(path, value),
    nested: (path) => resolver.nested(path),
  }
}

/**
 * Changes made to the documents of a model. Needs a replica set. The driver
 * reconnects and continues after a network error.
 */
export class ModelChangeStream<Model extends ModelClass> implements AsyncIterable<
  ModelChange<InstanceType<Model>>
> {
  #stream: ChangeStream
  #received: Document[] = []
  #closed = Promise.withResolvers<undefined>()
  #options: ModelOptions

  constructor(
    readonly model: Model,
    options: WatchOptions = {}
  ) {
    const {
      client,
      connection,
      where,
      operations = ['insert', 'update', 'replace', 'delete'],
      ...streamOptions
    } = options

    const match: Document[] = [{ operationType: { $in: operations } }]
    if (where) {
      const filter = new FilterBuilder(prefixedResolver(model.$resolver, 'fullDocument'))
      where(filter)
      match.push(filter.toFilter())
    }

    this.#options = { client, connection }
    this.#stream = model
      .$collection(this.#options)
      .watch([{ $match: { $and: match } }], { fullDocument: 'updateLookup', ...streamOptions })
  }

  get resumeToken(): ResumeToken {
    return this.#stream.resumeToken
  }

  /**
   * The stream starts with the first change you wait for. Call this method to
   * start it right away, so that no change is missed.
   */
  async start(): Promise<this> {
    const change = await this.#stream.tryNext()
    if (change) {
      this.#received.push(change)
    }
    return this
  }

  #toModel(document?: Document | null): InstanceType<Model> | null {
    return document ? this.model.$createFromDocument(document, this.#options) : null
  }

  #toChange(raw: Document): ModelChange<InstanceType<Model>> {
    return {
      operation: raw.operationType,
      id: raw.documentKey?._id,
      model: this.#toModel(raw.fullDocument),
      before: this.#toModel(raw.fullDocumentBeforeChange),
      updatedFields: raw.updateDescription?.updatedFields ?? {},
      removedFields: raw.updateDescription?.removedFields ?? [],
      resumeToken: raw._id,
      raw,
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ModelChange<InstanceType<Model>>, void, void> {
    try {
      while (true) {
        const change = this.#received.shift() ?? (await this.#next())
        if (!change) {
          return
        }
        yield this.#toChange(change)
      }
    } finally {
      await this.close()
    }
  }

  /**
   * Returns nothing once the stream is closed. Servers before MongoDB 7 may take
   * one second to interrupt the pending request, so we do not wait for it.
   */
  async #next(): Promise<Document | undefined> {
    const next = this.#stream.next().catch((error) => {
      if (this.#stream.closed) {
        return undefined
      }
      throw error
    })

    return Promise.race([next, this.#closed.promise])
  }

  async close(): Promise<void> {
    this.#closed.resolve(undefined)
    await this.#stream.close()
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close()
  }
}
