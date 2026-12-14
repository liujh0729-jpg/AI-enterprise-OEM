/**
 * Browser-safe reads for values that arrive as untyped JSON in Client code.
 *
 * The Host face keeps its own full helper set in `src/core/json.ts`; this module
 * carries only the text read the Client renders, so no Client module reaches into
 * a Host-owned module.
 */

/**
 * Read a scalar as text.
 * @param value - the value to read.
 * @returns strings unchanged, finite numbers and booleans stringified, and everything else empty.
 */
export function strOf (value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}
