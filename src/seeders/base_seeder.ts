/*
 * Adapted from the base seeder of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { QueryClient } from '../client/query_client.ts'

export class BaseSeeder {
  /**
   * Environments of Node.js in which the seeder runs. All of them by default
   */
  static environment?: string[]

  constructor(public client: QueryClient) {}

  async run(): Promise<void> {}
}
