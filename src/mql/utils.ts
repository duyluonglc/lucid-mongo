/**
 * Removes the optional properties that were not given. The driver would send
 * them as null, which the server rejects.
 */
export function compact(values: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}
