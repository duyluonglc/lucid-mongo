import type { Document } from 'mongodb'

/**
 * An aggregation expression: a constant, a field path like "$price", a variable
 * like "$$NOW", or an operator like { $add: [...] }.
 *
 * A string that starts with "$" and an object with "$" keys are evaluated by the
 * server. Wrap the values that come from user input with "expr.literal".
 */
export type Expression = string | number | boolean | null | Date | Document | readonly unknown[]

/**
 * Direction of a sort, or the metadata to sort by
 */
export type SortSpec = 1 | -1 | Document
