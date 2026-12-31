import { ObjectId } from 'mongodb'
import type { Document } from 'mongodb'
import type { TestContext } from '@japa/runner/core'

import { MongoDatabase } from '../src/database/main.ts'
import type { ConnectionConfig } from '../src/types/database.ts'
import type { MongoEmitter } from '../src/types/events.ts'
import type { MongoQueryEvent } from '../src/types/query.ts'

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

/**
 * Database dropped at the end of the test. Reported queries are collected in
 * the "queries" array
 */
export function createTestDatabase(
  { cleanup }: Pick<TestContext, 'cleanup'>,
  url: string = MONGO_URL,
  config: Partial<ConnectionConfig> = {}
) {
  const queries: MongoQueryEvent[] = []
  const emitter: MongoEmitter = {
    async emit(event, data) {
      if (event === 'mongo:query') {
        queries.push(data as MongoQueryEvent)
      }
    },
  }

  const mongo = new MongoDatabase(
    {
      connection: 'primary',
      connections: {
        primary: { ...config, url, database: `lucid_mongo_${new ObjectId()}`, debug: true },
      },
    },
    emitter
  )

  cleanup(async () => {
    await mongo.connection().db.dropDatabase()
    await mongo.close()
  })

  return { mongo, queries }
}

/**
 * Removes the "_id" to compare documents
 */
export function withoutId(documents: Document[]) {
  return documents.map(({ _id, ...document }) => document)
}
