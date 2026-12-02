/**
 * @file Shared "is there a bypass marker adjacent to this node?" scanner used
 *   by the rules that support an inline opt-out comment
 *   (`no-which-for-local-bin` → `oxlint-disable-next-line
 *   vowen/no-which-for-local-bin`, `prefer-ellipsis-char` →
 *   `oxlint-disable-next-line vowen/prefer-ellipsis-char`,
 *   `use-vowen-canonical-api-token-getter` → `vowen-api-token-getter: allow
 *   direct-env`). Why a source-text line scan instead of the AST comment APIs:
 *   at the catalog-pinned oxlint version the plugin engine's
 *   `getCommentsBefore` / `getCommentsAfter` return nothing for the nodes these
 *   rules report on, so a comment-attachment approach silently fails to
 *   suppress. Scanning the raw source by line is engine-version-independent.
 *   `makeBypassChecker(context, bypassRe)` reads the source once per
 *   `create(context)` call and returns `hasBypassComment(node)`. A node is
 *   bypassed when the marker appears on the node's own line, trailing comment
 *   or in the contiguous block of comment lines directly above it — the walk
 *   stops at the first non-comment, non-blank line so the marker must be
 *   genuinely adjacent, not somewhere arbitrary earlier in the file.
 */

import {
  ruleNameForMarker,
  suppressionWaives,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/suppression-rules.mts'
import type { RuleContext } from '../rule/types.mts'

export interface BypassPosition {
  readonly loc?:
    | { readonly start?: { readonly line?: number | undefined } | undefined }
    | null
    | undefined
  readonly range?: readonly [number, number] | undefined
}

// How far up a contiguous leading-comment block to look for a bypass marker,
// counted from the line the flagged node starts on.
//
// This is the ONE place either window is defined, so a rule can never drift
// its own lookback out of step with the rest (`max-file-lines` used to
// hard-code its own `<= 5`).
//
// Sized against `max-file-lines`, which counts EVERY line — comments
// included — toward its 500-line soft cap. So a lookback window is not free:
// it is budgeted out of the same line count that cap measures. Twelve lines
// fits a real justification (what the marker exempts, and why the rule is
// wrong here) at ~2% of the soft cap, while still keeping the marker close
// enough to what it exempts to mean something. Three was too tight to explain
// anything — a normal-length reason silently pushed the marker out of reach
// and the bypass just did not apply, with no warning.
export const MAX_LEADING_COMMENT_LINES = 12

// The same idea at FILE scope: how far into a file to accept a header-level
// bypass marker. Larger than the node window because an `@file` docblock runs
// longer than a function's leading comment, and the marker belongs inside that
// block rather than jammed above it. A marker buried past the header is not a
// file-level statement of intent, which is the point of bounding it at all.
export const MAX_FILE_HEADER_COMMENT_LINES = 20

// The DOCUMENTATION budget: a JSDoc `/** */` block documenting the symbol
// beneath it gets twice the header budget. Docs are the sanctioned home for
// parser lock-step notes and API contracts, so they never need an allow
// marker — but they stay bounded; discussion past this belongs in
// docs/vowen/agents.md/** behind a link.
export const MAX_DOC_COMMENT_LINES = 40

// A line that is entirely a comment (`//`, `/*`, or a `*` block continuation).
// Used to keep walking upward through a contiguous comment block.
const COMMENT_LINE_RE = /^\s*(?:\*|\/\*|\/\/)/

// A line that carries a comment and nothing else, which is the placement
// this helper exists to recognize.
const COMMENT_ONLY_LINE_RE = /^\s*(?:#|\/\*|\/\/)/

/**
 * True when `line` is a suppression comment on a line of its own that waives
 * `id`. Line-scanning rules pair this with their own same-line check so both
 * placements work:
 * `isLineMarkered(ownLine) || markerOnlyLineAllows(lineAbove, '<id>')`.
 *
 * `id` may be the rule's historical opt-out name; the table resolves it.
 */
export function markerOnlyLineAllows(line: string, id: string): boolean {
  return COMMENT_ONLY_LINE_RE.test(line) && suppressionWaives(line, id)
}

/**
 * The plugin-owned bypass checker: build a `hasBypassComment(node)` for a
 * rule's `oxlint-disable-next-line <rule>` opt-out by `id` alone — no
 * hand-written regex at the call site. This is the ONE place the
 * `oxlint-disable` opt-out is matched, so a rule can't mis-spell the grammar;
 * `makeBypassChecker` stays the generic primitive for other marker namespaces
 * (e.g. `vowen-api-token-getter: allow <id>`). A rule does: `const allowed =
 * makeBypassCommentChecker(context, 'my-opt-out-id')`.
 */
export function makeBypassCommentChecker(
  context: RuleContext,
  id: string,
): (node: BypassPosition) => boolean {
  // `id` is the rule's historical opt-out name; the table resolves it to the
  // rule the directive now spells, so callers keep their own id.
  return makeBypassChecker(context, ruleNameForMarker(id) ?? `vowen/${id}`)
}

/**
 * The raw source text for the file being linted, across the context shapes the
 * oxlint plugin engine exposes (`getSourceCode().getText()` vs a `sourceCode`
 * with `getText()` or a `.text` field).
 */
export function sourceTextOf(context: RuleContext): string {
  const sourceCode = context.getSourceCode
    ? context.getSourceCode()
    : context.sourceCode
  if (typeof sourceCode?.getText === 'function') {
    return sourceCode.getText()
  }
  return (sourceCode as { text?: string | undefined })?.text ?? ''
}

/**
 * 1-based start line of a node, derived from `loc` when present, else by
 * counting newlines up to the node's start offset in `sourceText`. Returns -1
 * when neither is available.
 */
function nodeStartLine(node: BypassPosition, sourceText: string): number {
  const locLine = node?.loc?.start?.line
  if (typeof locLine === 'number') {
    return locLine
  }
  const start = node.range?.[0]
  if (typeof start !== 'number') {
    return -1
  }
  let line = 1
  for (let i = 0; i < start && i < sourceText.length; i += 1) {
    if (sourceText.charCodeAt(i) === 10 /* '\n' */) {
      line += 1
    }
  }
  return line
}

/**
 * Build a `hasBypassComment(node)` predicate for `rule`, reading the source
 * once. True when a `-disable-next-line` naming that rule is on the node's own
 * line or in the contiguous comment block immediately above it.
 *
 * Takes a RULE NAME rather than a regex now: the vowen has one suppression
 * syntax, so every caller was passing a regex that spelled the same thing a
 * different way. `suppressionWaives` reads the comma-separated list, so one
 * directive can waive several rules and this agrees with oxlint about which.
 */
export function makeBypassChecker(
  context: RuleContext,
  rule: string,
): (node: BypassPosition) => boolean {
  return makeLineMatcher(context, {
    test: (line: string): boolean => suppressionWaives(line, rule),
  })
}

/**
 * The same walk as {@link makeBypassChecker}, driven by a raw pattern instead
 * of a rule name: true when `bypassRe` matches the node's own line or a line in
 * the contiguous comment block above it.
 *
 * A handful of rules own a marker family of their own, named after the API they
 * steer callers toward rather than `vowen/<rule>`. They read through here so
 * the vowen suppression table keeps describing exactly one grammar.
 */
export function makeLineMatcher(
  context: RuleContext,
  bypassRe: { test: (line: string) => boolean },
): (node: BypassPosition) => boolean {
  const sourceText = sourceTextOf(context)
  const sourceLines = sourceText.split(/\r?\n/)

  return function hasBypassComment(node: BypassPosition): boolean {
    const line = nodeStartLine(node, sourceText)
    if (line < 1) {
      return false
    }
    // sourceLines is 0-indexed; node line is 1-based, so the node's own line
    // is sourceLines[line - 1]. Check that, trailing-comment case, first.
    const ownIdx = line - 1
    if (
      ownIdx >= 0 &&
      ownIdx < sourceLines.length &&
      bypassRe.test(sourceLines[ownIdx]!)
    ) {
      return true
    }
    // Then walk up through a contiguous leading-comment block.
    for (
      let idx = ownIdx - 1;
      idx >= 0 && idx >= ownIdx - MAX_LEADING_COMMENT_LINES;
      idx -= 1
    ) {
      // A node can report a line past the end of the text this context hands
      // back, so treat a missing line as blank rather than throwing — a guard
      // that crashes takes the whole lint run down with it.
      const text = sourceLines[idx] ?? ''
      if (bypassRe.test(text)) {
        return true
      }
      // Stop once we pass a non-comment, non-blank line: the marker must be in
      // the comment block adjacent to the read, not arbitrarily earlier.
      if (text.trim() !== '' && !COMMENT_LINE_RE.test(text)) {
        break
      }
    }
    return false
  }
}

// Canonical single-file lockstep-mirror marker. A verbatim upstream mirror — a
// shim kept byte-close to its upstream source so it stays trivially diffable
// when upstream bumps — carries ONE header line naming the upstream source plus
// the SHA it was copied at:
//
//   // @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c
//
// It is the single-file analogue of the multi-file `BEGIN LOCK-STEP HEADER`
// block — same "name the upstream source + sha" provenance convention, one line
// because a verbatim mirror has exactly one upstream source. `<upstream-path>`
// is a non-whitespace token: the path inside the upstream submodule (a file-fork
// row's `upstream_path`) or the upstream module a conformance shim re-exposes.
// `<sha>` is the 40-hex upstream commit the mirror was copied at, reusing the
// lockstep schema's FULL_SHA_PATTERN. Like the `oxlint-disable` markers above the
// regex is UNANCHORED — the reader line-scans the raw header. Defined ONCE here
// the marker-reading home, so rules, the validator, and the format-deriver
// can't drift on the grammar.
export const LOCKSTEP_MIRROR_MARKER_RE =
  /@lockstep-mirror\s+(\S+)\s+@\s+([0-9a-f]{40})/

export interface LockstepMirrorMarker {
  readonly upstreamPath: string
  readonly sha: string
}

/**
 * Parse the `@lockstep-mirror <upstream-path> @ <sha>` header marker from a
 * file's source text. The marker must live in the leading comment block —
 * before the first non-comment statement, the same first-lines header window
 * `max-file-lines` scans — so a stray match deep in the file (a doc example, a
 * fixture string) can't turn an arbitrary file into a declared mirror. Returns
 * the parsed `{ upstreamPath, sha }`, or undefined when no well-formed marker
 * is present in the header. A raw-line scan, engine-version-independent,
 * exactly like `makeBypassChecker`.
 */
export function parseLockstepMirrorMarker(
  sourceText: string,
): LockstepMirrorMarker | undefined {
  const lines = sourceText.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    // Skip a leading shebang and any blank lines ahead of the comment block.
    if (trimmed === '' || trimmed.startsWith('#!')) {
      continue
    }
    // The marker must sit in the leading comment block: stop at the first
    // real (non-comment) line so a later match in the file body never counts.
    if (!COMMENT_LINE_RE.test(line)) {
      break
    }
    const m = LOCKSTEP_MIRROR_MARKER_RE.exec(line)
    if (m) {
      return { upstreamPath: m[1]!, sha: m[2]! }
    }
  }
  return undefined
}
