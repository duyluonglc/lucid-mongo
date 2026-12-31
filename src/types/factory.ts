/*
 * Follows the types of the factories from @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { Faker } from '@faker-js/faker'

import type { FactoryBuilder } from '../factories/factory_builder.ts'
import type { TransactionClient } from '../client/transaction_client.ts'
import type { ModelAttributes, ModelClass } from './model.ts'

/**
 * Shared by a factory and the factories of its relationships
 */
export interface FactoryContext {
  faker: Faker
  isStubbed: boolean
  $trx: TransactionClient | undefined
}

export type FactoryAttributes<Model extends ModelClass> = Partial<
  ModelAttributes<InstanceType<Model>>
>

/**
 * A factory returned by "build", used as a relationship of another one
 */
export interface FactoryReference {
  query(): FactoryBuilder<any, any, any>
}

export type FactoryRelations = Record<string, () => FactoryReference>

export type DefineCallback<Model extends ModelClass> = (
  ctx: FactoryContext
) => FactoryAttributes<Model> | Promise<FactoryAttributes<Model>>

export type StateCallback<Model extends ModelClass> = (
  model: InstanceType<Model>,
  ctx: FactoryContext,
  builder: FactoryBuilder<Model, any, any>
) => unknown

export type NewUpCallback<Model extends ModelClass> = (
  attributes: FactoryAttributes<Model>,
  ctx: FactoryContext,
  model: Model,
  builder: FactoryBuilder<Model, any, any>
) => InstanceType<Model>

export type MergeCallback<Model extends ModelClass> = (
  model: InstanceType<Model>,
  attributes: FactoryAttributes<Model>,
  ctx: FactoryContext,
  builder: FactoryBuilder<Model, any, any>
) => void

export type FactoryEvent = 'make' | 'makeStubbed' | 'create'

export type FactoryHook<Model extends ModelClass> = (
  builder: FactoryBuilder<Model, any, any>,
  model: InstanceType<Model>,
  ctx: FactoryContext
) => void | Promise<void>

/**
 * Builder of a relationship, given to the callback of "with"
 */
export type RelationBuilder<Factory> = Factory extends () => infer Reference
  ? Reference extends { query(): infer Builder }
    ? Builder
    : never
  : never

export type StubIdCallback = (counter: number, model: unknown) => unknown
