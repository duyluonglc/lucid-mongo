import type {
  Document,
  Hint,
  CollationOptions,
  ReadConcernLike,
  ReadPreferenceLike,
  WriteConcern,
} from 'mongodb'

/**
 * Operators accepted by the "where" methods
 */
export type WhereOperator =
  | '='
  | '!='
  | '<>'
  | '>'
  | '>='
  | '<'
  | '<='
  | 'in'
  | 'not in'
  | 'like'
  | 'not like'
  | 'ilike'
  | 'not ilike'
  | 'between'
  | 'not between'

export type ColumnOperator = '=' | '!=' | '<>' | '>' | '>=' | '<' | '<='

export type SortDirection = 'asc' | 'desc'

/**
 * Converts the names and the values used by the application to the ones
 * stored in the database.
 */
export interface FieldResolver {
  field(path: string): string
  value(path: string, value: unknown): unknown

  /**
   * Resolver for the documents stored inside a field
   */
  nested(path: string): FieldResolver
}

/**
 * Longitude and latitude, in this order
 */
export type Position = [longitude: number, latitude: number]

export type Geometry = { type: string; coordinates: unknown }

/**
 * Options understood by the query builder. They are forwarded to the
 * operations that support them
 */
export interface QueryOptions {
  collation?: CollationOptions
  hint?: Hint
  comment?: unknown
  maxTimeMS?: number
  readPreference?: ReadPreferenceLike
  readConcern?: ReadConcernLike
  writeConcern?: WriteConcern
  allowDiskUse?: boolean
  batchSize?: number
  let?: Document
}

/**
 * The command a query builder is going to execute
 */
export type CompiledQuery =
  | { collection: string; operation: 'find'; filter: Document; options: Document }
  | { collection: string; operation: 'aggregate'; pipeline: Document[]; options: Document }

export interface CursorPage<Row> {
  data: Row[]
  meta: { perPage: number; hasMorePages: boolean; nextCursor: string | null }
}

/**
 * Data of the "mongo:query" event
 */
export interface MongoQueryEvent {
  connection: string
  database: string
  collection: string
  operation: string
  command: Document
  model?: string
  inTransaction: boolean

  /**
   * Output of process.hrtime
   */
  duration: [number, number]
  error?: Error
}
