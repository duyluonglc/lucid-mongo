/*
 * Adapted from @adonisjs/lucid by the AdonisJS core team, MIT license
 */

import { AssertionError } from 'node:assert'
import type { PluginFn } from '@japa/runner/types'
import { TestContext } from '@japa/runner/core'
import type { ApplicationService } from '@adonisjs/core/types'

import type { BaseModel } from '../orm/base_model.ts'
import { MongoDatabase } from '../database/main.ts'
import type { ModelClass } from '../types/model.ts'

declare module '@japa/runner/core' {
  interface TestContext {
    mongo: MongoTestAssertions
  }
}

/**
 * Assertions about the documents. Field names and values are the ones of the
 * database.
 */
export class MongoTestAssertions {
  constructor(
    protected app: ApplicationService,
    protected connectionName?: string
  ) {}

  connection(connectionName: string) {
    return new MongoTestAssertions(this.app, connectionName)
  }

  async #count(collection: string, data: Record<string, unknown>): Promise<number> {
    const mongo = await this.app.container.make(MongoDatabase)
    return mongo.connection(this.connectionName).from(collection).where(data).count()
  }

  /**
   * Asserts that documents match the data, exactly "count" of them when given
   */
  async assertHas(collection: string, data: Record<string, unknown>, count?: number) {
    const actual = await this.#count(collection, data)
    if (count === undefined ? actual > 0 : actual === count) {
      return
    }

    throw new AssertionError({
      message: `Expected collection '${collection}' to have ${count ?? 'some'} documents matching ${JSON.stringify(data)}, but found ${actual}`,
      actual,
      expected: count ?? '>= 1',
      operator: 'assertHas',
    })
  }

  async assertMissing(collection: string, data: Record<string, unknown>) {
    const actual = await this.#count(collection, data)
    if (actual > 0) {
      throw new AssertionError({
        message: `Expected collection '${collection}' to have no documents matching ${JSON.stringify(data)}, but found ${actual}`,
        actual,
        expected: 0,
        operator: 'assertMissing',
      })
    }
  }

  async assertCount(collection: string, expected: number) {
    const actual = await this.#count(collection, {})
    if (actual !== expected) {
      throw new AssertionError({
        message: `Expected collection '${collection}' to have ${expected} documents, but found ${actual}`,
        actual,
        expected,
        operator: 'assertCount',
      })
    }
  }

  assertEmpty(collection: string) {
    return this.assertCount(collection, 0)
  }

  async #findModel(model: BaseModel) {
    const Model = model.constructor as ModelClass
    const id = model.$primaryKeyValue
    if (id === undefined) {
      throw new Error('Cannot assert on the model: its primary key is undefined')
    }

    const found = await Model.find(id, { connection: this.connectionName })
    return { found, name: Model.name, id: String(id) }
  }

  async assertModelExists(model: BaseModel) {
    const { found, name, id } = await this.#findModel(model)
    if (!found) {
      throw new AssertionError({
        message: `Expected '${name}' model with primary key ${id} to exist, but it was not found`,
        actual: 'missing',
        expected: 'exists',
        operator: 'assertModelExists',
      })
    }
  }

  async assertModelMissing(model: BaseModel) {
    const { found, name, id } = await this.#findModel(model)
    if (found) {
      throw new AssertionError({
        message: `Expected '${name}' model with primary key ${id} to not exist, but it was found`,
        actual: 'exists',
        expected: 'missing',
        operator: 'assertModelMissing',
      })
    }
  }
}

/**
 * Japa plugin that adds "mongo" to the context of the tests
 */
export function mongoAssertions(app: ApplicationService): PluginFn {
  return function () {
    TestContext.getter('mongo', () => new MongoTestAssertions(app), true)
  }
}
