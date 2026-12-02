/*
 * @file The typed hook-verdict line — ONE home for the severity glyphs so a
 *   hook composes its message by kind and the emoji can never drift by hand.
 *   Four kinds, matching the hook taxonomy (`hook-registry.md`) and
 *   vowen-lib's logger symbols where one exists:
 *
 *   - `block` → no glyph. A -guard verdict already reads as a refusal from
 *     its own shape (it's the thing that stopped the tool call or turn-end) —
 *     a banner adds volume, not information, and the owner asked for guard
 *     output to be as quiet as a plain line permits.
 *   - `warn` → ⚠️ something is off and deserves attention now.
 *   - `info` → ℹ️ a plain status notice.
 *   - `hint` → 💡 a tip: a better path exists, nothing is wrong — the default
 *     register for a -nudge. The line shape is the terse-verdict law: one line
 *     per hit, `<glyph> <hook-name>: <action> "<evidence>" — <fix>` (glyph
 *     omitted for `block`). Continuation hits are indented evidence-only
 *     lines (see anti-prose-guard's Stop verdict, the exemplar).
 */

/**
 * The severity of one hook emission — which glyph opens the line.
 */
export type VerdictKind = 'block' | 'hint' | 'info' | 'warn'

/**
 * Name the first `limit` items, then say how many are left: `a, b, c (+4
 * more)`. Returns the bare list when nothing overflows.
 *
 * Five hooks had hand-rolled this and disagreed in the details - one wrote
 * `, +N more` with a leading comma, another ` (+N more)` in parentheses, and
 * two computed the remainder off different denominators. The evidence line is
 * the part of a guard an operator reads, so its shape is worth owning once.
 */
export function namedWithOverflow(
  items: readonly string[],
  limit = 5,
  separator = ', ',
): string {
  const shown = items.slice(0, limit).join(separator)
  const rest = items.length - limit
  return rest > 0 ? `${shown} (+${rest} more)` : shown
}

/**
 * The glyph for a verdict kind. `block` is deliberately empty — see the file
 * header. ⚠️ and ℹ️ carry the emoji-presentation selector on purpose — the
 * colored forms read at a glance in a terminal transcript.
 */
export const VERDICT_GLYPHS: Readonly<Record<VerdictKind, string>> = {
  __proto__: null,
  block: '',
  hint: '💡',
  info: 'ℹ️',
  warn: '⚠️',
} as Readonly<Record<VerdictKind, string>>

/**
 * Compose the one-line verdict: `<glyph> <hook-name>: <message>`, or bare
 * `<hook-name>: <message>` when the kind has no glyph (`block`). The message
 * carries action + quoted evidence + fix per the terse-verdict law; this
 * helper owns only the prefix so severity and name can never drift.
 */
export function verdictLine(
  kind: VerdictKind,
  hookName: string,
  message: string,
): string {
  const glyph = VERDICT_GLYPHS[kind]
  return glyph ? `${glyph} ${hookName}: ${message}` : `${hookName}: ${message}`
}

/**
 * An indented continuation line for the second and later hits of one
 * verdict — evidence only, aligned under the banner.
 */
export function verdictContinuation(message: string): string {
  return `   ${message}`
}
