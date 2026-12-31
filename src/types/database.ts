import type {
  ClientEncryptionCreateDataKeyProviderOptions,
  KMSProviders,
  MongoClientOptions,
} from 'mongodb'

import type { MigratorConfig, SeederConfig } from './migration.ts'

/**
 * Encryption of the columns declared with "@column.encrypted". Needs the
 * "mongodb-client-encryption" package
 */
export interface EncryptionConfig {
  /**
   * Master key of 96 bytes, encoded in base64. It protects the data keys, and it
   * is never sent to the database. Losing it means losing the encrypted values
   */
  localKey?: string

  /**
   * Key management services, like AWS KMS. Recommended in production
   */
  kmsProviders?: KMSProviders

  /**
   * Provider of the new data keys. Defaults to the first one
   */
  provider?: string

  /**
   * Identifies the master key within the key management service
   */
  masterKey?: ClientEncryptionCreateDataKeyProviderOptions['masterKey']

  /**
   * Database and collection that store the encrypted data keys. Defaults to
   * "__keyVault", in the database of the connection
   */
  keyVaultNamespace?: string
}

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
  encryption?: EncryptionConfig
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
