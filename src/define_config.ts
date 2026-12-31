import type { ConnectionConfig, MongoConfig } from './types/database.ts'

/**
 * Defines the config of the "config/mongodb.ts" file
 */
export function defineConfig<Connections extends Record<string, ConnectionConfig>>(config: {
  connection: NoInfer<Extract<keyof Connections, string>>
  connections: Connections
  prettyPrintDebugQueries?: boolean
}): MongoConfig {
  return config
}
