import type { IndexOptions, IndexSpecification } from 'mongodb'

import type { QueryClient } from '../../client/query_client.ts'

export function createIndex(
  client: QueryClient,
  collection: string,
  index: IndexSpecification,
  options: IndexOptions = {}
) {
  return client.execute({ collection, operation: 'createIndex', command: { index, options } }, () =>
    client.collection(collection).createIndex(index, options)
  )
}
