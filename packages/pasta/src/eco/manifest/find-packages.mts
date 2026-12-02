// MIT licensed. See LICENSE in the generated library.
// Copyright (c) 2026 Vowen Authors
// MIT licensed. See LICENSE in the generated library.
// Vowen adaptation: each name is matched independently; caller RegExp state is untouched.
import { RangeErrorCtor, TypeErrorCtor } from '../../primordials/error.mts'
import { RegExpCtor, RegExpPrototypeTest } from '../../primordials/regexp.mts'
import { getSmolManifest } from '../../exe/smol/manifest.mts'

export const FIND_PACKAGES_PATTERN_MAX_LEN = 256

export function jsFindPackages(lockfile, pattern) {
  let regex
  if (pattern instanceof RegExpCtor) {
    if (pattern.source.length > FIND_PACKAGES_PATTERN_MAX_LEN) {
      throw new RangeErrorCtor(
        `pattern exceeds maximum length (${FIND_PACKAGES_PATTERN_MAX_LEN})`,
      )
    }
    regex = new RegExpCtor(pattern.source, pattern.flags)
  } else {
    if (typeof pattern !== 'string') {
      throw new TypeErrorCtor('pattern must be a string or RegExp')
    }
    if (pattern.length > FIND_PACKAGES_PATTERN_MAX_LEN) {
      throw new RangeErrorCtor(
        `pattern exceeds maximum length (${FIND_PACKAGES_PATTERN_MAX_LEN})`,
      )
    }
    regex = new RegExpCtor(pattern)
  }
  const result = []
  const packages = lockfile.packages
  const { length } = packages
  for (let index = 0; index < length; index++) {
    const item = packages[index]
    regex.lastIndex = 0
    if (RegExpPrototypeTest(regex, item.name)) {
      result[result.length] = item
    }
  }
  return result
}

const smol = getSmolManifest()
export const findPackages = smol ? smol.findPackages : jsFindPackages
