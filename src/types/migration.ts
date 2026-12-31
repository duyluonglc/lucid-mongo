/*
 * The shapes follow the migrator and the seeders of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { CreateIndexesOptions, Document, IndexDescription, IndexDirection } from 'mongodb'

import type { QueryClient } from '../client/query_client.ts'

/**
 * The "migrations" property of a connection
 */
export interface MigratorConfig {
  /**
   * Folders of the migrations, relative to the root of the application
   */
  paths?: string[]

  /**
   * Collection that stores the history. The lock uses the same name followed by
   * "_lock"
   */
  collectionName?: string
  naturalSort?: boolean
  disableRollbacksInProduction?: boolean
}

/**
 * The "seeders" property of a connection
 */
export interface SeederConfig {
  paths?: string[]
  naturalSort?: boolean
}

interface SharedMigratorOptions {
  connectionName?: string
  disableLocks?: boolean

  /**
   * Time in milliseconds after which the lock of a dead process expires
   */
  lockTtl?: number
}

export type MigratorOptions = SharedMigratorOptions &
  ({ direction: 'up' } | { direction: 'down'; batch?: number; step?: number })

/**
 * A file found on the disk
 */
export interface FileNode {
  /**
   * Path from the root of the application, without the extension
   */
  name: string
  absPath: string
  getSource(): Promise<unknown>
}

export interface MigratedFileNode {
  status: 'pending' | 'completed' | 'error'
  file: FileNode
  batch: number
}

export interface MigrationListNode {
  name: string
  status: 'pending' | 'migrated' | 'corrupt'
  batch?: number
  migrationTime?: Date
}

export interface SeederFileNode {
  status: 'pending' | 'completed' | 'failed' | 'ignored'
  error?: any
  file: FileNode
}

export interface SeederConstructor {
  environment?: string[]
  new (client: QueryClient): { run(): Promise<void> }
}

/**
 * A field name, a list of them, or a MongoDB index specification
 */
export type IndexFields = string | string[] | Record<string, IndexDirection>

export type IndexOptions = CreateIndexesOptions &
  Omit<IndexDescription, 'key'> & {
    /**
     * Short for "partialFilterExpression"
     */
    partial?: Document
  }

export interface TimeSeriesOptions {
  timeField: string
  metaField?: string
  granularity?: 'seconds' | 'minutes' | 'hours'
  expireAfterSeconds?: number
}

export interface VectorSearchIndexOptions {
  name?: string
  dimensions: number
  similarity: 'euclidean' | 'cosine' | 'dotProduct'
  quantization?: 'none' | 'scalar' | 'binary'

  /**
   * Fields that can be used to filter the search
   */
  filters?: string[]
}

export interface ValidationOptions {
  level?: 'off' | 'strict' | 'moderate'
  action?: 'error' | 'warn' | 'errorAndLog'
}
