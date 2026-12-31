import type { MongoClientOptions } from 'mongodb'

import type { MigratorConfig, SeederConfig } from './migration.ts'

/**
 * Config of a single connection
 */
export interface ConnectionConfig {
  /**
   * Connection string, either "mongodb://" or "mongodb+srv://"
   */
  url: string

  /**
   * Database name. Takes precedence over the name found in the URL
   */
  database?: string

  /**
   * Options given to the MongoClient as they are
   */
  options?: MongoClientOptions

  /**
   * Emit the "mongo:query" event for every query. The event contains the values
   * used by the query.
   */
  debug?: boolean
  migrations?: MigratorConfig
  seeders?: SeederConfig
}

/**
 * Shape of the "config/mongodb.ts" file
 */
export interface MongoConfig {
  /**
   * Name of the default connection
   */
  connection: string
  connections: Record<string, ConnectionConfig>

  /**
   * Print the queries of the connections with the "debug" flag
   */
  prettyPrintDebugQueries?: boolean
}
