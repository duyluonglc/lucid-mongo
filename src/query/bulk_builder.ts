import type { AnyBulkWriteOperation, Document } from 'mongodb'

import { UpdateBuilder } from './update_builder.ts'
import type { UpdateInput } from './query_builder.ts'
import type { FieldResolver } from '../types/query.ts'
import { FilterBuilder } from './filter_builder.ts'

type Conditions = Record<string, unknown> | ((query: FilterBuilder) => void)

export interface BulkOptions {
  /**
   * An unordered write continues when one of the operations fails. Defaults to
   * true
   */
  ordered?: boolean
}

/**
 * Collects writes to send them in a single request
 */
export class BulkBuilder {
  #operations: AnyBulkWriteOperation[] = []
  #resolver: FieldResolver
  #toDocument: (values: object) => Document

  constructor(resolver: FieldResolver, toDocument: (values: object) => Document) {
    this.#resolver = resolver
    this.#toDocument = toDocument
  }

  #filter(conditions: Conditions): Document {
    const builder = new FilterBuilder(this.#resolver)
    if (typeof conditions === 'function') {
      conditions(builder)
    } else {
      builder.where(conditions)
    }
    return builder.toFilter()
  }

  #update(input: UpdateInput) {
    const builder = new UpdateBuilder(this.#resolver)
    if (typeof input === 'function') {
      input(builder)
    } else {
      builder.set(input)
    }
    return builder.toUpdate()
  }

  insert(values: object): this {
    this.#operations.push({ insertOne: { document: this.#toDocument(values) } })
    return this
  }

  updateOne(
    conditions: Conditions,
    update: UpdateInput,
    { upsert = false }: { upsert?: boolean } = {}
  ): this {
    this.#operations.push({
      updateOne: { filter: this.#filter(conditions), ...this.#update(update), upsert },
    })
    return this
  }

  updateMany(conditions: Conditions, update: UpdateInput): this {
    this.#operations.push({
      updateMany: { filter: this.#filter(conditions), ...this.#update(update) },
    })
    return this
  }

  deleteOne(conditions: Conditions): this {
    this.#operations.push({ deleteOne: { filter: this.#filter(conditions) } })
    return this
  }

  deleteMany(conditions: Conditions): this {
    this.#operations.push({ deleteMany: { filter: this.#filter(conditions) } })
    return this
  }

  toOperations(): AnyBulkWriteOperation[] {
    return this.#operations
  }
}
