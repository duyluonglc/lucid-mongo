import { inspect } from 'node:util'

import type { MongoQueryEvent } from '../types/query.ts'

/**
 * Prints a query to the console
 */
export function prettyPrint(event: MongoQueryEvent) {
  const milliseconds = event.duration[0] * 1000 + event.duration[1] / 1e6
  const label = event.model ? `${event.connection} ${event.model}` : event.connection
  const command = inspect(event.command, { depth: null, colors: process.stdout.isTTY })

  console.log(
    `[${label}] ${event.collection}.${event.operation} (${milliseconds.toFixed(2)} ms) ${command}`
  )
  if (event.error) {
    console.log(`  failed: ${event.error.message}`)
  }
}
