// MIT licensed. See LICENSE in the generated library.

/**
 * @file `getPackageVersions(lockfile, name)` — returns all `PackageRef`s that
 *   match the given name in a `ParsedLockfile`. Returns an empty array when no
 *   match exists.
 */

import { getSmolManifest } from '../../exe/smol/manifest.mts'

export function jsGetPackageVersions(lockfile, name) {
  const idx = lockfile._index[name]
  if (idx === undefined) {
    return []
  }
  if (typeof idx === 'number') {
    const pkg = lockfile.packages[idx]
    return pkg ? [pkg] : []
  }
  const result = []
  for (let i = 0, { length } = idx; i < length; i++) {
    const pkg = lockfile.packages[idx[i]]
    if (pkg) {
      result[result.length] = pkg
    }
  }
  return result
}

const smol = getSmolManifest()

export const getPackageVersions = smol
  ? smol.getPackageVersions
  : jsGetPackageVersions
