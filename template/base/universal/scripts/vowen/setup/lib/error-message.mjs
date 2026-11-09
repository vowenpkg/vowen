/**
 * @file Extracts a readable message from a caught value for setup scripts
 *   that run before dependency installation.
 */

/**
 * Extract a human-readable message from any caught value.
 *
 * Returns the Error's own message, or `'Unknown error'` for `null`,
 * `undefined`, an empty string, `'[object Object]'`, or an Error with no
 * message. Every other value is coerced to string.
 */
export function errorMessage(value) {
  if (value instanceof Error) {
    return value.message || 'Unknown error'
  }
  if (value === null || value === undefined) {
    return 'Unknown error'
  }
  const s = String(value)
  if (s === '' || s === '[object Object]') {
    return 'Unknown error'
  }
  return s
}
