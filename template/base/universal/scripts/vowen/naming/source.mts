/**
 * @file Source filename stems shared by naming checks.
 */

import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

// A source-file extension at end of name: `.jsx`/`.tsx`, `.js`/`.ts` with an
// optional `c` prefix (`.cjs`/`.cts`), or the `m` prefix (`.mjs`/`.mts`).
const SOURCE_EXT_RE = /\.(?:[jt]sx|c?[jt]s|m[jt]s)$/

/**
 * The basename with its source extension removed, or undefined when the path
 * carries no source extension.
 */
export function sourceStem(filePath: string): string | undefined {
  const base = path.posix.basename(normalizePath(filePath))
  if (!SOURCE_EXT_RE.test(base)) {
    return undefined
  }
  return base.replace(SOURCE_EXT_RE, '')
}
