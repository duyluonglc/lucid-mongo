import { BaseCheck, Result } from '@adonisjs/core/health'
import type { HealthCheckResult } from '@adonisjs/core/types/health'

import type { Connection } from '../../connection/index.ts'

/**
 * Health check that pings the database server
 */
export class MongoCheck extends BaseCheck {
  #connection: Connection
  name: string

  constructor(connection: Connection) {
    super()
    this.#connection = connection
    this.name = `MongoDB health check (${connection.name})`
  }

  async run(): Promise<HealthCheckResult> {
    const metaData = { connection: { name: this.#connection.name } }

    try {
      await this.#connection.db.command({ ping: 1 })
      return Result.ok('Successfully connected to the MongoDB server').mergeMetaData(metaData)
    } catch (error: any) {
      return Result.failed(error.message || 'Connection failed', error).mergeMetaData(metaData)
    }
  }
}
