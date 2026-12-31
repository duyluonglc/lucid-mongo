import type { MongoEmitter } from '../src/types/events.ts'

/**
 * Matches the "compose.yml" file. The server is a single node replica set
 */
export const MONGO_URL =
  process.env.MONGO_URL ??
  `mongodb://localhost:${process.env.MONGO_PORT ?? 27018}/lucid_mongo_test?directConnection=true`

/**
 * Nothing listens on this port
 */
export const UNREACHABLE_URL = 'mongodb://127.0.0.1:1/app?directConnection=true'

/**
 * Emitter that records the events
 */
export function createEmitter() {
  const events: string[] = []
  const emitter: MongoEmitter = {
    async emit(event) {
      events.push(event)
    },
  }

  return { emitter, events }
}
