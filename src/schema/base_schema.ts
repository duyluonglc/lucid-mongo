/*
 * Follows the design of the base schema from @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { SchemaBuilder } from './schema_builder.ts'
import type { QueryClient } from '../client/query_client.ts'

/**
 * Base class of the migrations. Changes made with "this.schema" and "this.defer"
 * are queued, and executed in order after "up" or "down" returns.
 *
 * Migrations are not atomic. MongoDB can not create indexes or change a
 * collection within a transaction.
 */
export abstract class BaseSchema {
  readonly schema: SchemaBuilder

  constructor(
    readonly db: QueryClient,
    readonly file: string = ''
  ) {
    this.schema = new SchemaBuilder(db)
  }

  now(): Date {
    return new Date()
  }

  /**
   * Runs a callback after the changes queued before it
   */
  defer(callback: (db: QueryClient) => Promise<void>): void {
    this.schema.defer(() => callback(this.db))
  }

  async execUp(): Promise<void> {
    await this.up()
    await this.schema.run()
  }

  async execDown(): Promise<void> {
    await this.down()
    await this.schema.run()
  }

  async up(): Promise<void> {}
  async down(): Promise<void> {}
}
