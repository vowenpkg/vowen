// MIT licensed. See LICENSE in the generated library.

/**
 * @file URL parsing helpers — `parseUrl` (safe `new URL(...)` wrapper that
 *   returns `undefined` instead of throwing) and `createRelativeUrl` (compose a
 *   relative path against an optional base).
 */

import {
  StringPrototypeEndsWith,
  StringPrototypeReplace,
} from '../primordials/string.mts'

const UrlCtor = URL

/**
 * Create a relative URL for testing.
 *
 * @example
 *   ;```typescript
 *   createRelativeUrl('/api/test') // 'api/test'
 *   createRelativeUrl('/api/test', { base: 'https://example.com' }) // 'https://example.com/api/test'
 *   ```
 */
export function createRelativeUrl(path, options) {
  const { base = '' } = {
    __proto__: null,
    ...options,
  }
  // Remove leading slash to make it relative.
  const relativePath = StringPrototypeReplace(path, /^\//, '')

  if (base) {
    let baseUrl = base
    if (!StringPrototypeEndsWith(baseUrl, '/')) {
      baseUrl += '/'
    }
    return baseUrl + relativePath
  }

  return relativePath
}

/**
 * Parse a value as a URL.
 *
 * @example
 *   ;```typescript
 *   parseUrl('https://example.com') // URL { href: 'https://example.com/' }
 *   parseUrl('invalid') // undefined
 *   ```
 */
export function parseUrl(value) {
  try {
    return new UrlCtor(value)
  } catch {}
  return undefined
}
