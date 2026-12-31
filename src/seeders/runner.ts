/*
 * Adapted from the seeders runner of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { ApplicationService } from '@adonisjs/core/types'

import { SeedersSource } from './source.ts'
import type { Connection } from '../connection/index.ts'
import type { MongoDatabase } from '../database/main.ts'
import type { FileNode, SeederConstructor, SeederFileNode } from '../types/migration.ts'

/**
 * Executes the seeders of a connection
 */
export class SeedersRunner {
  #connection: Connection
  readonly nodeEnvironment: string

  constructor(
    private readonly db: MongoDatabase,
    private readonly app: ApplicationService,
    connectionName?: string
  ) {
    this.#connection = db.connection(connectionName || db.primaryConnectionName)
    this.nodeEnvironment = app.nodeEnvironment
  }

  getList(): Promise<FileNode[]> {
    return new SeedersSource(this.#connection.config, this.app).getSeeders()
  }

  /**
   * Executes a seeder. Its failure is reported by the returned node
   */
  async run(file: FileNode): Promise<SeederFileNode> {
    const seeder: SeederFileNode = { status: 'pending', file }

    try {
      const Seeder = (await file.getSource()) as SeederConstructor
      if (typeof Seeder !== 'function' || typeof Seeder.prototype?.run !== 'function') {
        throw new Error(`Invalid seeder class exported by "${file.name}"`)
      }

      if (Seeder.environment && !Seeder.environment.includes(this.nodeEnvironment)) {
        seeder.status = 'ignored'
        return seeder
      }

      await new Seeder(this.#connection.queryClient).run()
      seeder.status = 'completed'
    } catch (error) {
      seeder.status = 'failed'
      seeder.error = error
    }

    return seeder
  }

  /**
   * Closes the connections
   */
  async close(): Promise<void> {
    await this.db.close()
  }
}
