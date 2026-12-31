/*
 * Adapted from the factory manager of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { Faker } from '@faker-js/faker'

import { FactoryRuntime } from './context.ts'
import { FactoryModel } from './factory_model.ts'
import type { ModelClass } from '../types/model.ts'
import type { DefineCallback, StubIdCallback } from '../types/factory.ts'

export { FactoryModel, type Factory as BuiltFactory } from './factory_model.ts'
export { FactoryBuilder } from './factory_builder.ts'
export type * from '../types/factory.ts'

export class FactoryManager {
  #runtime = new FactoryRuntime()

  define<Model extends ModelClass>(
    model: Model,
    callback: DefineCallback<Model>
  ): FactoryModel<Model> {
    return new FactoryModel<Model>(model, callback, this.#runtime)
  }

  /**
   * Uses another instance of Faker, like one with a locale
   */
  useFaker(faker: Faker): void {
    this.#runtime.useFaker(faker)
  }

  /**
   * Changes the ids given by "makeStubbed". A new ObjectId by default
   */
  stubId(callback: StubIdCallback): void {
    this.#runtime.stubId(callback)
  }
}

export const Factory = new FactoryManager()
export default Factory
