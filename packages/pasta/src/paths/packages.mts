// MIT licensed. See LICENSE in the generated library.
// Copyright (c) 2026 Vowen Authors
// MIT licensed. See LICENSE in the generated library.
// Vowen adaptation: package paths use the input's lexical flavor, never the host's cwd.

import { hasUncPathPrefix, hasUncPathShare } from './shared.mts'
import { RegExpPrototypeTest } from '../primordials/regexp.mts'
import {
  StringPrototypeEndsWith,
  StringPrototypeIncludes,
  StringPrototypeReplaceAll,
  StringPrototypeSlice,
} from '../primordials/string.mts'
import { getNodePath } from '../node/path.mts'

const manifestName = 'package.json'
const drivePrefix = /^[A-Za-z]:/

/**
 * Backslashes, a drive prefix (including drive-relative C:foo), or a complete
 * UNC prefix select Windows lexical rules on every host. Other inputs use
 * POSIX rules. A leading /c is POSIX, not an implicit MSYS drive conversion.
 */
function windowsPath(filepath) {
  return (
    StringPrototypeIncludes(filepath, '\\') ||
    RegExpPrototypeTest(drivePrefix, filepath) ||
    (hasUncPathPrefix(filepath) && hasUncPathShare(filepath))
  )
}

function normalized(filepath, flavor) {
  let result = flavor.normalize(filepath)
  const root = flavor.parse(result).root
  // Node represents a bare drive's current directory as C:.; retain C: and
  // never turn it into the absolute drive root C:/.
  if (
    root.length === 2 &&
    RegExpPrototypeTest(drivePrefix, root) &&
    result === root + '.'
  ) {
    result = root
  }
  // Keep / and drive-root separators; a UNC share uses //server/share.
  if (
    StringPrototypeEndsWith(result, flavor.sep) &&
    result !== flavor.sep &&
    !(result === root && StringPrototypeEndsWith(root, ':\\'))
  ) {
    result = StringPrototypeSlice(result, 0, -1)
  }
  return flavor.sep === '\\'
    ? StringPrototypeReplaceAll(result, '\\', '/')
    : result
}

/**
 * Only an exact, case-sensitive final package.json names a manifest. A trailing
 * separator explicitly names a directory, even when it is called package.json.
 * Windows-shaped strings are interpreted lexically on POSIX too; C:package.json
 * is a drive-relative manifest rather than a POSIX colon-containing filename.
 */
export function isPackageJsonFile(filepath) {
  return (
    filepath === manifestName ||
    StringPrototypeEndsWith(filepath, '/package.json') ||
    StringPrototypeEndsWith(filepath, '\\package.json') ||
    (RegExpPrototypeTest(drivePrefix, filepath) &&
      StringPrototypeSlice(filepath, 2) === manifestName)
  )
}

export function resolvePackageJsonDirname(filepath) {
  const path = getNodePath()
  const flavor = windowsPath(filepath) ? path.win32 : path.posix
  return normalized(
    isPackageJsonFile(filepath) ? flavor.dirname(filepath) : filepath,
    flavor,
  )
}

export function resolvePackageJsonPath(filepath) {
  const path = getNodePath()
  const flavor = windowsPath(filepath) ? path.win32 : path.posix
  // Normalize before joining so a bare C: becomes C:. for the join. Joining
  // C: directly would incorrectly produce an absolute C:/package.json.
  return normalized(
    isPackageJsonFile(filepath)
      ? filepath
      : flavor.join(flavor.normalize(filepath), manifestName),
    flavor,
  )
}
