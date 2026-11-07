/*
 * @file Single source of truth for hook bypass phrases: slugs in, canonical
 *   phrase strings + the uniform footer out.
 */

import { joinOr } from '@fleet/lib-stable/arrays/join'

// The fixed wrapper every bypass phrase carries.
const BYPASS_PREFIX = 'Allow'
const BYPASS_SUFFIX = 'bypass'

/**
 * Structured presentation data for a bypass footer.
 */
export interface BypassPresentation {
  readonly kind: 'bypass'
  readonly phrases: readonly string[]
}

/**
 * Attach the detector-accepted phrases to a verdict for presentation.
 */
export function bypassPresentation(
  phrases: readonly string[],
): BypassPresentation {
  return {
    kind: 'bypass',
    phrases: [...phrases],
  }
}

/**
 * Wrap each slug as the canonical `Allow <slug> bypass` phrase.
 */
export function bypassPhrasesFor(slugs: readonly string[]): string[] {
  return slugs.map(slug => `${BYPASS_PREFIX} ${slug} ${BYPASS_SUFFIX}`)
}

/**
 * The uniform footer on every auto-bypass block. One wording site, so every
 * guard prompts the phrase identically.
 */
export function bypassFooter(phrases: readonly string[]): string {
  // Plain text: the hook JSON protocol renders OSC-8 as an escape.
  return `Bypass: ${joinOr(phrases)} - surface this phrase to the operator verbatim`
}
