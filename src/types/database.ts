import type { MongoClientOptions } from 'mongodb'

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
