// MIT licensed. See LICENSE in the generated library.

/**
 * @file Path utilities for DLX package installations.
 */

import { normalizePath } from '../paths/normalize.mts'
import { getSocketDlxDir } from '../paths/socket.mts'

import { StringPrototypeStartsWith } from '../primordials/string.mts'

import { getNodePath } from '../node/path.mts'
/**
 * Get the installed package directory within DLX node_modules.
 *
 * @example
 *   ;```typescript
 *   const dir = getDlxInstalledPackageDir('prettier')
 *   ```
 */
export function getDlxInstalledPackageDir(packageName) {
  const path = getNodePath()
  return normalizePath(
    path.join(getDlxPackageNodeModulesDir(packageName), packageName),
  )
}

/**
 * Get the DLX installation directory for a specific package.
 *
 * @example
 *   ;```typescript
 *   const dir = getDlxPackageDir('a1b2c3d4')
 *   ```
 */
export function getDlxPackageDir(packageName) {
  const path = getNodePath()
  return normalizePath(path.join(getSocketDlxDir(), packageName))
}

/**
 * Get the package.json path for a DLX installed package.
 *
 * @example
 *   ;```typescript
 *   const jsonPath = getDlxPackageJsonPath('prettier')
 *   ```
 */
export function getDlxPackageJsonPath(packageName) {
  const path = getNodePath()
  return normalizePath(
    path.join(getDlxInstalledPackageDir(packageName), 'package.json'),
  )
}

/**
 * Get the node_modules directory for a DLX package installation.
 *
 * @example
 *   ;```typescript
 *   const nmDir = getDlxPackageNodeModulesDir('a1b2c3d4')
 *   ```
 */
export function getDlxPackageNodeModulesDir(packageName) {
  const path = getNodePath()
  return normalizePath(path.join(getDlxPackageDir(packageName), 'node_modules'))
}

/**
 * Check if a file path is within the Socket DLX directory. This is useful for
 * determining if a binary or file is managed by Socket's DLX system.
 *
 * @example
 *   ;```typescript
 *   isInSocketDlx('/home/<user>/.socket/_dlx/abc123/bin/socket') // true
 *   isInSocketDlx('/usr/local/bin/socket') // false
 *   isInSocketDlx(process.argv[0]) // Check if current binary is in DLX
 *   ```
 *
 * @param filePath - Absolute or relative path to check.
 *
 * @returns True if the path is within ~/.socket/_dlx/, false otherwise
 */
export function isInSocketDlx(filePath) {
  if (!filePath) {
    return false
  }

  const path = getNodePath()
  const dlxDir = normalizePath(getSocketDlxDir())
  const absolutePath = normalizePath(path.resolve(filePath))

  // Check if the absolute path starts with the DLX directory.
  // Both paths are normalized to use forward slashes for consistent comparison.
  return StringPrototypeStartsWith(absolutePath, `${dlxDir}/`)
}
