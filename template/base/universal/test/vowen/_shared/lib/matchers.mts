/**
 * @file Vowen-canonical custom vitest matchers, registered globally from
 *   `test/vowen/scripts/setup.mts` via `expect.extend`. Currently:
 *   `toContainPath` — a separator-agnostic path-segment assertion for
 *   filesystem paths. Both sides use the canonical `normalizePath` before the
 *   matcher checks segment boundaries. Imports the normalization leaf directly
 *   so global setup does not load unrelated platform and environment helpers.
 */

import { normalizePath } from '../../../../../../../.vowen/scripts/paths/normalize.mts'

export interface PathMatcherResult {
  pass: boolean
  message: () => string
}

function normalizedPathContains(received: string, expected: string): boolean {
  if (expected.length === 0) {
    return false
  }
  let searchFrom = 0
  while (searchFrom <= received.length - expected.length) {
    const matchIndex = received.indexOf(expected, searchFrom)
    if (matchIndex === -1) {
      return false
    }
    const afterIndex = matchIndex + expected.length
    const startsAtBoundary =
      expected.charCodeAt(0) === 47 /* '/' */ ||
      matchIndex === 0 ||
      received.charCodeAt(matchIndex - 1) === 47 /* '/' */
    const endsAtBoundary =
      expected.charCodeAt(expected.length - 1) === 47 /* '/' */ ||
      afterIndex === received.length ||
      received.charCodeAt(afterIndex) === 47 /* '/' */
    if (startsAtBoundary && endsAtBoundary) {
      return true
    }
    searchFrom = matchIndex + 1
  }
  return false
}

// Implementation kept separate from registration so it unit-tests directly
// without spinning up vitest's expect.extend machinery.
export function toContainPathResult(
  received: unknown,
  expected: string,
): PathMatcherResult {
  const receivedPaths =
    typeof received === 'string'
      ? [received]
      : Array.isArray(received) &&
          received.every(value => typeof value === 'string')
        ? received
        : undefined
  if (!receivedPaths) {
    return {
      pass: false,
      message: () =>
        `expected a string path or string path array, received ${typeof received} (${String(received)})`,
    }
  }
  const normReceived = receivedPaths.map(value => normalizePath(value))
  const normExpected = normalizePath(expected)
  const pass = normReceived.some(value =>
    normalizedPathContains(value, normExpected),
  )
  const displayedReceived =
    normReceived.length === 1
      ? `"${normReceived[0]}"`
      : JSON.stringify(normReceived)
  return {
    pass,
    message: () =>
      pass
        ? `expected ${displayedReceived} not to contain path segment "${normExpected}"`
        : `expected ${displayedReceived} to contain path segment "${normExpected}"`,
  }
}
