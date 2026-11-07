// MIT licensed. See LICENSE in the generated library.

/**
 * @file Format detection by file extension.
 */

import { StringPrototypeEndsWith } from '../primordials/string.mjs'

/**
 * Detect archive format from file path.
 *
 * @example
 *   ;```typescript
 *   detectArchiveFormat('package.tar.gz') // 'tar.gz'
 *   detectArchiveFormat('archive.zip') // 'zip'
 *   detectArchiveFormat('data.csv') // undefined
 *   ```
 *
 * @param filePath - Path to archive file.
 *
 * @returns Archive format or undefined if unknown
 */
export function detectArchiveFormat(filePath) {
  const lower = filePath.toLowerCase()
  if (StringPrototypeEndsWith(lower, '.tar.gz')) {
    return 'tar.gz'
  }
  if (StringPrototypeEndsWith(lower, '.tgz')) {
    return 'tgz'
  }
  if (StringPrototypeEndsWith(lower, '.tar')) {
    return 'tar'
  }
  if (StringPrototypeEndsWith(lower, '.zip')) {
    return 'zip'
  }
  return undefined
}
