/**
 * @file `walkComments` — every comment token in `source`, with oxc-shape
 *   metadata (kind / content / position / newlines / attachedTo). Comment types
 *   \+ the classifier live in `comment-types.mts`. Import from
 *   `../ast/index.mts`.
 */

import { classifyCommentContent } from './comment-types.mts'
import type {
  CommentContent,
  CommentKind,
  CommentPosition,
  CommentSite,
} from './comment-types.mts'
import type { AcornNode, ParseOptions } from './core.mts'
import {
  byteToCharOffset,
  DEFAULT_PARSE_OPTIONS,
  offsetToLineCol,
  parseWasm,
  splitLines,
} from './core.mts'

/**
 * Wire-shape of a single Comment record on the AST root, emitted by the
 * acorn-wasm parser when `parse(source, { collectComments: true })` is set.
 * Mirrors oxc's program.comments. `walkComments` translates this into
 * `CommentSite` (which adds the legacy `line` / `text` / `value` fields).
 */
interface ParsedComment {
  start: number
  end: number
  attachedTo: number | null
  kind: CommentKind
  content: CommentContent
  position: CommentPosition
  newlineBefore: boolean
  newlineAfter: boolean
}

/**
 * Internal record shape during the fallback scan. `position`, `newlines`,
 * `attachedTo`, and `content` are filled in by a second pass once the full
 * comment list is known.
 */
interface PendingComment {
  kind: CommentKind
  start: number
  end: number
  value: string
  fullText: string
  line: number
  text: string
}

/**
 * The comment body a `CommentSite` reports, with the delimiters stripped per
 * kind. Falls back to the full token when the delimiters are absent, which
 * happens on a truncated block the fallback scanner ran off the end of.
 */
function commentValueFromText(kind: CommentKind, fullText: string): string {
  if (kind === 'Line') {
    return fullText.startsWith('//') ? fullText.slice(2) : fullText
  }
  if (kind === 'Hashbang') {
    return fullText.startsWith('#!') ? fullText.slice(2) : fullText
  }
  // SingleLineBlock or MultiLineBlock.
  return fullText.startsWith('/*') && fullText.endsWith('*/')
    ? fullText.slice(2, -2)
    : fullText
}

/**
 * Translate one parser-emitted `ParsedComment` into a `CommentSite`, bolting on
 * the legacy `line` / `text` / `value` fields that pre-date parser support.
 */
function commentSiteFromParsed(
  source: string,
  lines: readonly string[],
  pc: ParsedComment,
): CommentSite {
  const { line } = offsetToLineCol(source, pc.start)
  // The parser reports BYTE offsets; slice indexes UTF-16 units. They diverge
  // cumulatively after the source's first non-ASCII character, so slicing raw
  // would return text starting mid-token.
  const fullText = source.slice(
    byteToCharOffset(source, pc.start),
    byteToCharOffset(source, pc.end),
  )
  return {
    kind: pc.kind,
    content: pc.content,
    position: pc.position,
    newlines: {
      before: pc.newlineBefore,
      after: pc.newlineAfter,
    },
    start: pc.start,
    end: pc.end,
    attachedTo: pc.attachedTo == null ? -1 : pc.attachedTo,
    value: commentValueFromText(pc.kind, fullText),
    line,
    text: (lines[line - 1] ?? '').trim(),
  }
}

/**
 * Fast path: parser-level comment collection. The acorn-wasm parser exposes
 * `Options.collectComments` — when set, the AST root carries a `comments` array
 * of oxc-shape records ready-classified (kind / content / position /
 * attachedTo / newlineBefore+after).
 *
 * Returns `undefined` when the parser rejected the input (fragment, syntax
 * error, future syntax) or reported no `comments` array, which is the signal to
 * fall back to the tolerant scanner.
 */
function collectParsedCommentSites(
  source: string,
  options?: ParseOptions | undefined,
): CommentSite[] | undefined {
  try {
    const parsed = parseWasm(source, {
      __proto__: null,
      ...DEFAULT_PARSE_OPTIONS,
      ...options,
      collectComments: true,
    } as unknown as ParseOptions) as
      | (AcornNode & { comments?: ParsedComment[] | undefined })
      | undefined
    const parsedComments = parsed?.['comments']
    if (Array.isArray(parsedComments)) {
      const lines = splitLines(source)
      return parsedComments.map((pc): CommentSite =>
        commentSiteFromParsed(source, lines, pc),
      )
    }
  } catch {
    // Parser rejected the input. Fall through to the legacy scanner — it's
    // tolerant of incomplete inputs and is the documented escape hatch.
  }
  return undefined
}

/**
 * The ES2023 hashbang, valid only at offset 0. Returns the record plus the
 * offset the main scan resumes at, or `undefined` when `source` has none.
 */
function scanHashbangComment(
  source: string,
  lines: readonly string[],
): PendingComment | undefined {
  const len = source.length
  if (
    len < 2 ||
    source.charCodeAt(0) !== 35 /* # */ ||
    source.charCodeAt(1) !== 33 /* ! */
  ) {
    return undefined
  }
  let j = 2
  while (j < len && source.charCodeAt(j) !== 10 /* \n */) {
    j += 1
  }
  return {
    kind: 'Hashbang',
    start: 0,
    end: j,
    value: source.slice(2, j),
    fullText: source.slice(0, j),
    line: 1,
    text: (lines[0] ?? '').trim(),
  }
}

/**
 * Offset just past the `'…'` or `"…"` literal opening at `start`. A backslash
 * escapes the next character, so `'\''` does not end early. An unterminated
 * literal runs to the end of the source: a newline does NOT close it, matching
 * the scanner this replaced.
 */
function offsetAfterStringLiteral(
  source: string,
  start: number,
  quote: string,
): number {
  const len = source.length
  let i = start + 1
  while (i < len) {
    const c = source[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === quote) {
      return i + 1
    }
    i += 1
  }
  return i
}

/**
 * Offset just past the `` `…` `` literal opening at `start`, or just past the
 * `${` that opens its first expression slot. The scan deliberately stops at
 * `${` and hands the rest back to the caller as ordinary code: the closing
 * brace is not tracked, so the template's own closing backtick reads as an
 * opening one. That is the shape the character scanner has always had.
 */
function offsetAfterTemplateLiteral(source: string, start: number): number {
  const len = source.length
  let i = start + 1
  while (i < len) {
    const c = source[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    // `${` opens an expression slot — drop out of template mode.
    if (c === '$' && source.charCodeAt(i + 1) === 123 /* '{' */) {
      return i + 2
    }
    if (c === '`') {
      return i + 1
    }
    i += 1
  }
  return i
}

/**
 * The `//` comment opening at `start`, running to the next line break or the
 * end of the source.
 */
function scanLineCommentAt(
  source: string,
  lines: readonly string[],
  start: number,
): PendingComment {
  const len = source.length
  let j = start + 2
  while (j < len && source.charCodeAt(j) !== 10) {
    j += 1
  }
  const { line } = offsetToLineCol(source, start)
  return {
    kind: 'Line',
    start,
    end: j,
    value: source.slice(start + 2, j),
    fullText: source.slice(start, j),
    line,
    text: (lines[line - 1] ?? '').trim(),
  }
}

/**
 * The `/*` comment opening at `start`. A body carrying a line break is a
 * `MultiLineBlock`, otherwise a `SingleLineBlock`.
 */
function scanBlockCommentAt(
  source: string,
  lines: readonly string[],
  start: number,
): PendingComment {
  const len = source.length
  let j = start + 2
  while (j < len - 1) {
    if (
      source.charCodeAt(j) === 42 /* '*' */ &&
      source.charCodeAt(j + 1) === 47 /* '/' */
    ) {
      j += 2
      break
    }
    j += 1
  }
  const body = source.slice(start + 2, j - 2)
  const isMulti = body.includes('\n') || body.includes('\r')
  const { line } = offsetToLineCol(source, start)
  return {
    kind: isMulti ? 'MultiLineBlock' : 'SingleLineBlock',
    start,
    end: j,
    value: body,
    fullText: source.slice(start, j),
    line,
    text: (lines[line - 1] ?? '').trim(),
  }
}

/**
 * Character scan for comment tokens, aware of `'…'`, `"…"`, and `` `…` `` so it
 * skips over strings and templates. A `//` inside a regex literal is a known
 * gap it does not disambiguate.
 */
function scanPendingComments(
  source: string,
  lines: readonly string[],
): PendingComment[] {
  const pending: PendingComment[] = []
  const len = source.length
  let i = 0
  const hashbang = scanHashbangComment(source, lines)
  if (hashbang) {
    pending.push(hashbang)
    i = hashbang.end
  }
  while (i < len) {
    const c = source[i]!
    if (c === "'" || c === '"') {
      i = offsetAfterStringLiteral(source, i, c)
      continue
    }
    if (c === '`') {
      i = offsetAfterTemplateLiteral(source, i)
      continue
    }
    if (c === '/' && source.charCodeAt(i + 1) === 47 /* '/' */) {
      const comment = scanLineCommentAt(source, lines, i)
      pending.push(comment)
      i = comment.end
      continue
    }
    if (c === '/' && source.charCodeAt(i + 1) === 42 /* '*' */) {
      const comment = scanBlockCommentAt(source, lines, i)
      pending.push(comment)
      i = comment.end
      continue
    }
    i += 1
  }
  return pending
}

/**
 * Offset of the next non-trivia token at or after `from`, skipping whitespace
 * and any later comments. `-1` when the source ends first.
 */
function nextNonTriviaCommentOffset(source: string, from: number): number {
  const len = source.length
  let p = from
  while (p < len) {
    const ch = source.charCodeAt(p)
    // Whitespace.
    if (
      ch === 32 /* space */ ||
      ch === 9 /* tab */ ||
      ch === 10 /* \n */ ||
      ch === 13 /* \r */
    ) {
      p += 1
      continue
    }
    // Line comment to skip.
    if (ch === 47 /* / */ && source.charCodeAt(p + 1) === 47 /* / */) {
      while (p < len && source.charCodeAt(p) !== 10) {
        p += 1
      }
      continue
    }
    // Block comment to skip.
    if (ch === 47 /* / */ && source.charCodeAt(p + 1) === 42 /* * */) {
      p += 2
      while (p < len - 1) {
        if (
          source.charCodeAt(p) === 42 /* * */ &&
          source.charCodeAt(p + 1) === 47 /* / */
        ) {
          p += 2
          break
        }
        p += 1
      }
      continue
    }
    return p
  }
  return -1
}

/**
 * Whether only blanks separate `offset` from the previous line break.
 * Start-of-file counts as a newline: the start boundary is effectively one for
 * attachment purposes.
 */
function hasNewlineBeforeComment(source: string, offset: number): boolean {
  let p = offset - 1
  while (p >= 0) {
    const ch = source.charCodeAt(p)
    if (ch === 10 /* \n */ || ch === 13 /* \r */) {
      return true
    }
    if (ch !== 32 && ch !== 9) {
      return false
    }
    p -= 1
  }
  return true
}

/**
 * Whether only blanks separate `offset` from the next line break or the end of
 * the source.
 */
function hasNewlineAfterComment(source: string, offset: number): boolean {
  const len = source.length
  let p = offset
  while (p < len) {
    const ch = source.charCodeAt(p)
    if (ch === 10 /* \n */ || ch === 13 /* \r */) {
      return true
    }
    if (ch !== 32 && ch !== 9) {
      return false
    }
    p += 1
  }
  return true
}

/**
 * Second pass over the scanned records: compute `position`, `newlines`,
 * `attachedTo`, and `content` now that the full comment list is known.
 */
function enrichPendingComments(
  source: string,
  pending: readonly PendingComment[],
): CommentSite[] {
  return pending.map((pc): CommentSite => {
    const before = hasNewlineBeforeComment(source, pc.start)
    const after = hasNewlineAfterComment(source, pc.end)
    const position: CommentPosition = before ? 'Leading' : 'Trailing'
    const attachedTo =
      position === 'Leading' ? nextNonTriviaCommentOffset(source, pc.end) : -1
    const content = classifyCommentContent(pc.kind, pc.fullText, pc.value)
    return {
      kind: pc.kind,
      content,
      position,
      newlines: { before, after },
      start: pc.start,
      end: pc.end,
      attachedTo,
      value: pc.value,
      line: pc.line,
      text: pc.text,
    }
  })
}

/**
 * Walk every comment token in `source`. Hooks that grade or filter comments
 * (no-meta-comments, pointer-comment, comment-tone) use this so they don't
 * false-positive on comment-looking content inside string literals or
 * template strings.
 *
 * Each `CommentSite` carries oxc-shape metadata: `kind`, `content`,
 * `position`, `newlines`, and `attachedTo`.
 *
 * Opt-in: comment collection is OFF by default — pass `{ comments: true }`
 * to enable it. Returns `[]` when off, with zero scanner cost.
 *
 * The acorn-wasm parser has no `onComment` callback, so the fallback path
 * scans characters directly and is aware of `'…'`, `"…"`, and `` `…` `` so
 * it skips over strings/templates correctly. A `//` inside a regex literal
 * is a known gap it does not disambiguate.
 *
 * Returns comments in source order.
 */
export function walkComments(
  source: string,
  options?: ParseOptions | undefined,
): CommentSite[] {
  // Opt-in. Default is OFF — caller must explicitly enable with
  // `{ comments: true }`. Modeled on oxc's collection-on-demand.
  const opts = { __proto__: null, ...options } as typeof options
  if (opts?.comments !== true) {
    return []
  }
  const parsedSites = collectParsedCommentSites(source, options)
  if (parsedSites) {
    return parsedSites
  }
  return enrichPendingComments(
    source,
    scanPendingComments(source, splitLines(source)),
  )
}
