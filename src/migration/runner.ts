/*
 * Adapted from the migration runner of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { EventEmitter } from 'node:events'
import type { ApplicationService } from '@adonisjs/core/types'

import * as errors from './errors.ts'
import { MigrationLock } from './lock.ts'
import { migratorConfig, MigrationSource } from './source.ts'
import type { BaseSchema } from '../schema/base_schema.ts'
import type { Connection } from '../connection/index.ts'
import type { MongoDatabase } from '../database/main.ts'
import type { QueryClient } from '../client/query_client.ts'
import type {
  FileNode,
  MigratedFileNode,
  MigrationListNode,
  MigratorConfig,
  MigratorOptions,
} from '../types/migration.ts'

export const DEFAULT_MIGRATIONS_COLLECTION = 'adonis_schema'

/**
 * Names of the collections used by the migrator
 */
export function migrationCollections(config: MigratorConfig) {
  const history = config.collectionName ?? DEFAULT_MIGRATIONS_COLLECTION
  return { history, lock: `${history}_lock` }
}

type SchemaConstructor = new (db: QueryClient, file: string) => BaseSchema

/**
 * Executes the migrations of a connection, in one direction.
 *
 * Migrations are not atomic. When one fails, the runner stops and does not
 * record it, but the changes it has already made remain.
 */
export class MigrationRunner extends EventEmitter {
  #connection: Connection
  #client: QueryClient
  #config: MigratorConfig
  #source: MigrationSource
  #collections: { history: string; lock: string }
  #lock?: MigrationLock
  #isBooted = false

  readonly direction: 'up' | 'down'
  readonly isInProduction: boolean
  disableLocks: boolean

  /**
   * Migrations of the current run, by name
   */
  migratedFiles: Record<string, MigratedFileNode> = {}
  error: Error | null = null

  constructor(
    private readonly db: MongoDatabase,
    app: ApplicationService,
    private readonly options: MigratorOptions
  ) {
    super()
    this.#connection = db.connection(options.connectionName || db.primaryConnectionName)
    this.#client = this.#connection.queryClient
    this.#config = migratorConfig(this.#connection.config)
    this.#source = new MigrationSource(this.#connection.config, app)
    this.#collections = migrationCollections(this.#config)
    this.direction = options.direction
    this.disableLocks = !!options.disableLocks
    this.isInProduction = app.inProduction
  }

  get status(): 'pending' | 'completed' | 'skipped' | 'error' {
    if (!this.#isBooted) {
      return 'pending'
    }
    if (this.error) {
      return 'error'
    }
    return Object.keys(this.migratedFiles).length ? 'completed' : 'skipped'
  }

  async #acquireLock() {
    if (this.disableLocks) {
      return
    }

    const lock = new MigrationLock(this.#client, this.#collections.lock, this.options.lockTtl)
    await lock.acquire()
    this.#lock = lock
    this.emit('acquire:lock')
  }

  async #releaseLock() {
    const lock = this.#lock
    if (!lock) {
      return
    }

    this.#lock = undefined
    await lock.release()
    this.emit('release:lock')
  }

  /**
   * Two processes running without locks can not record the same file twice
   */
  async #prepareHistory() {
    const { history } = this.#collections

    await this.#client.execute(
      { collection: history, operation: 'createIndex', command: { spec: { name: 1 } } },
      () => this.#client.collection(history).createIndex({ name: 1 }, { unique: true })
    )
  }

  /**
   * History of the migrations, the latest first
   */
  #history(afterBatch: number = 0) {
    return this.#client
      .from<{ name: string; batch: number; migration_time: Date }>(this.#collections.history)
      .whereRaw({ batch: { $gt: afterBatch } })
      .orderBy('_id', 'desc')
      .exec()
  }

  async #latestBatch(): Promise<number> {
    return (await this.#client.from(this.#collections.history).max<number>('batch')) ?? 0
  }

  async #execute(name: string) {
    const node = this.migratedFiles[name]

    try {
      if (this.#lock?.isLost) {
        throw new errors.E_MIGRATION_LOCK_LOST()
      }

      const Schema = (await node.file.getSource()) as SchemaConstructor
      if (typeof Schema?.prototype?.execUp !== 'function') {
        throw new errors.E_INVALID_SCHEMA_FILE([name])
      }

      const schema = new Schema(this.#client, name)
      this.emit('migration:start', node)

      if (this.direction === 'up') {
        await schema.execUp()
        await this.#client
          .from(this.#collections.history)
          .insert({ name, batch: node.batch, migration_time: new Date() })
      } else {
        await schema.execDown()
        await this.#client.from(this.#collections.history).whereRaw({ name }).delete()
      }

      node.status = 'completed'
      this.emit('migration:completed', node)
    } catch (error) {
      this.error = error as Error
      node.status = 'error'
      this.emit('migration:error', node)
      throw error
    }
  }

  #queue(file: FileNode, batch: number) {
    this.migratedFiles[file.name] = { status: 'pending', file, batch }
  }

  async #runUp() {
    const latest = await this.#latestBatch()
    const history = await this.#history()
    const existing = new Set(history.map(({ name }) => name))

    for (const file of await this.#source.getMigrations()) {
      if (!existing.has(file.name)) {
        this.#queue(file, latest + 1)
      }
    }

    for (const name of Object.keys(this.migratedFiles)) {
      await this.#execute(name)
    }
  }

  async #runDown(batch?: number, step?: number) {
    if (this.isInProduction && this.#config.disableRollbacksInProduction) {
      throw new errors.E_ROLLBACK_DISABLED()
    }

    batch ??= (await this.#latestBatch()) - 1

    const existing = await this.#history(batch)
    const migrations = await this.#source.getMigrations()
    const files = new Map(migrations.map((file) => [file.name, file]))

    /**
     * Nothing is rolled back when a file is missing
     */
    for (const { name } of existing) {
      if (!files.has(name)) {
        throw new errors.E_MISSING_SCHEMA_FILES([name])
      }
    }

    const selected = step === undefined || step <= 0 ? existing : existing.slice(0, step)
    for (const migration of selected) {
      this.#queue(files.get(migration.name)!, migration.batch)
    }

    for (const name of Object.keys(this.migratedFiles)) {
      await this.#execute(name)
    }
  }

  override on(event: 'start' | 'end' | 'acquire:lock' | 'release:lock', callback: () => void): this
  override on(
    event: 'migration:start' | 'migration:completed' | 'migration:error',
    callback: (file: MigratedFileNode) => void
  ): this
  override on(event: string, callback: (...args: any[]) => void): this {
    return super.on(event, callback)
  }

  /**
   * Migrations of the disk and of the history. The ones that have been executed
   * but are missing on the disk are "corrupt"
   */
  async getList(): Promise<MigrationListNode[]> {
    const rows = await this.#history()
    const history = new Map(rows.map((row) => [row.name, row]))
    const files = await this.#source.getMigrations()

    const list: MigrationListNode[] = files.map(({ name }) => {
      const migrated = history.get(name)
      history.delete(name)

      return migrated
        ? {
            name,
            batch: migrated.batch,
            status: 'migrated',
            migrationTime: migrated.migration_time,
          }
        : { name, status: 'pending' }
    })

    for (const { name, batch, migration_time: migrationTime } of [...history.values()].reverse()) {
      list.push({ name, batch, migrationTime, status: 'corrupt' })
    }

    return list
  }

  /**
   * Runs the migrations. Failures are stored in the "error" property
   */
  async run(): Promise<void> {
    this.emit('start')
    this.#isBooted = true

    try {
      await this.#acquireLock()
      await this.#prepareHistory()

      if (this.options.direction === 'up') {
        await this.#runUp()
      } else {
        await this.#runDown(this.options.batch, this.options.step)
      }
    } catch (error) {
      this.error = error as Error
    }

    try {
      await this.#releaseLock()
    } catch (error) {
      this.error ??= error as Error
    }

    this.emit('end')
  }

  /**
   * Closes the connections
   */
  async close(): Promise<void> {
    await this.db.close()
  }
}
