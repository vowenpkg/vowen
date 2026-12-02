/**
 * @file Pure GitHub token classification predicates shared across token
 *   resolution, native keyring capture, and Fnox wrappers.
 */

export function ghTokenIsUsable(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 20
}

/**
 * GitHub CLI v2.108.0+ issues expiring OAuth user-to-server tokens (`ghu_*`)
 * backed by a native refresh token. They must be retrieved on demand via
 * `gh auth token` rather than cached in memory or copied into static slots.
 */
export function isExpiringGhToken(value: unknown): value is `ghu_${string}` {
  return ghTokenIsUsable(value) && value.startsWith('ghu_')
}
