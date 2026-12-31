/*
 * Adapted from the factory model of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import Hooks from '@poppinss/hooks'

import * as errors from '../errors.ts'
import type { FactoryRuntime } from './context.ts'
import { FactoryBuilder } from './factory_builder.ts'
import type { ModelClass, RelationNames } from '../types/model.ts'
import type {
  DefineCallback,
  FactoryEvent,
  FactoryHook,
  FactoryReference,
  FactoryRelations,
  MergeCallback,
  NewUpCallback,
  StateCallback,
} from '../types/factory.ts'

const BUILDER_METHODS = [
  'connection',
  'client',
  'apply',
  'with',
  'merge',
  'mergeRecursive',
  'pivotAttributes',
  'useCtx',
  'tap',
  'make',
  'makeMany',
  'makeStubbed',
  'makeStubbedMany',
  'create',
  'createMany',
] as const

const UNSUPPORTED_RELATIONS = ['hasManyThrough', 'morphTo']

/**
 * The factory given by "build". Every method starts a new builder
 */
export type Factory<
  Model extends ModelClass,
  States extends string,
  Relations extends FactoryRelations,
> = Pick<FactoryBuilder<Model, States, Relations>, (typeof BUILDER_METHODS)[number]> & {
  query(): FactoryBuilder<Model, States, Relations>
}

/**
 * Definition of a factory: its attributes, states, relationships and hooks
 */
export class FactoryModel<
  Model extends ModelClass,
  States extends string = never,
  Relations extends FactoryRelations = {},
> {
  readonly states: Record<string, StateCallback<Model>> = {}
  readonly relations: Record<string, () => FactoryReference> = {}
  readonly hooks = new Hooks<any>()

  newUpModel: NewUpCallback<Model> = (attributes, _, model) => {
    if ((attributes as unknown) instanceof model) {
      return attributes as InstanceType<Model>
    }

    const instance = new model() as InstanceType<Model>
    instance.merge(attributes)
    return instance
  }

  mergeAttributes: MergeCallback<Model> = (model, attributes) => {
    model.merge(attributes)
  }

  constructor(
    readonly model: Model,
    readonly define: DefineCallback<Model>,
    readonly runtime: FactoryRuntime
  ) {}

  before(event: 'makeStubbed' | 'create', handler: FactoryHook<Model>): this {
    this.hooks.add(`before:${event}`, handler)
    return this
  }

  after(event: FactoryEvent, handler: FactoryHook<Model>): this {
    this.hooks.add(`after:${event}`, handler)
    return this
  }

  state<Name extends string>(
    name: Name,
    callback: StateCallback<Model>
  ): FactoryModel<Model, States | Name, Relations> {
    this.states[name] = callback
    return this as any
  }

  getState(name: string): StateCallback<Model> {
    if (!Object.hasOwn(this.states, name)) {
      throw new Error(`Cannot apply undefined state "${name}". Double check the model factory`)
    }
    return this.states[name]
  }

  /**
   * Declares the factory of a relationship of the model
   */
  relation<Name extends RelationNames<InstanceType<Model>>, Related extends () => FactoryReference>(
    name: Name,
    factory: Related
  ): FactoryModel<Model, States, Relations & Record<Name, Related>> {
    this.model.boot()
    const { type } = this.model.$getRelation(name)

    if (UNSUPPORTED_RELATIONS.includes(type)) {
      throw new errors.E_INVALID_RELATION([name, `Factories do not support "${type}"`])
    }

    this.relations[name] = factory
    return this as any
  }

  getRelation(name: string): () => FactoryReference {
    if (!Object.hasOwn(this.relations, name)) {
      throw new Error(
        `Cannot reference "${name}" relationship. Make sure to setup the relationship within the factory`
      )
    }
    return this.relations[name]
  }

  /**
   * Changes how the model is instantiated
   */
  newUp(callback: NewUpCallback<Model>): this {
    this.newUpModel = callback
    return this
  }

  /**
   * Changes how the attributes given to "merge" are assigned
   */
  merge(callback: MergeCallback<Model>): this {
    this.mergeAttributes = callback
    return this
  }

  build(): Factory<Model, States, Relations> {
    this.model.boot()
    const query = () => new FactoryBuilder<Model, States, Relations>(this as any)
    const factory: Record<string, unknown> = { query }

    for (const method of BUILDER_METHODS) {
      factory[method] = (...args: unknown[]) => (query()[method] as any)(...args)
    }

    return factory as Factory<Model, States, Relations>
  }
}
