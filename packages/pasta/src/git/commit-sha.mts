// MIT licensed. See LICENSE in the generated library.

/**
 * True when value is a full 40-character lowercase SHA-1 commit ID.
 */
export function isFullCommitSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
}
