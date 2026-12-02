/**
 * @file The vowen-pack ref shape, in one place for the vowen tier. A pack ref
 *   the full source commit SHA. GHCR derives the immutable `build-<sha256>` tag
 *   from this value; pack contents and the source revision share one
 *   `git rev-parse HEAD`. Only the FULL 40-char SHA counts. A short SHA cannot
 *   identify an immutable source revision, so it is skipped rather than
 *   half-accepted. The dep-0 seed keeps
 *   its own copy in `gen/bootstrap/src/resolve.mts` because it may not import
 *   from this tier. That duplication is the dep-0 boundary, not an oversight;
 *   within the vowen tier this module is the only source.
 */

const PACK_REF_RE = /^(?<sha>[0-9a-f]{40})$/

/**
 * The template SHA in a pack ref, or undefined when the ref is not a full SHA.
 */
export function packTemplateSha(ref: string): string | undefined {
  return PACK_REF_RE.exec(ref)?.groups?.['sha']
}

/**
 * Whether a ref is a full pack source SHA.
 */
export function isPackRef(ref: string): boolean {
  return packTemplateSha(ref) !== undefined
}
