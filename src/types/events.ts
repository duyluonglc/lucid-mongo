import type { MongoQueryEvent } from './query.ts'
import type { Connection } from '../connection/index.ts'

/**
 * Events emitted by the package
 */
export interface MongoEventsList {
  'mongo:query': MongoQueryEvent
  'mongo:connection:connect': Connection
  'mongo:connection:disconnect': Connection
  'mongo:connection:error': [error: Error, connection: Connection]
}

/**
 * The part of the AdonisJS emitter needed by the package
 */
export interface MongoEmitter {
  emit<Name extends keyof MongoEventsList>(event: Name, data: MongoEventsList[Name]): Promise<void>
}
