/*
 * @file Prose normalization for a CODE file's pattern-shaped detection.
 *
 *   A comment body and a plain string literal in a code file are PROSE. They
 *   hold sentences, table rows, fixture text, and version notes, and markdown
 *   formatting inside them SYNTHESIZES pattern syntax nobody wrote: `REDOS_RE`
 *   needs a `)` followed by `+` or `*`, and the bolded note `**(6+)**` supplies
 *   that trailing `*` out of its own closing delimiter. A markdown file already
 *   reads normalized lines for this reason. A `.mts` whose comments and fixture
 *   strings carry the same prose needs the same treatment, and until it got one
 *   a fixture table row was read as a quantified group.
 *
 *   So a code line is split into regions and only the prose ones are
 *   emphasis-stripped. A region keeps its bytes when a pattern written there is
 *   real pattern source:
 *     - a `/…/flags` regex literal, inside a comment body included
 *     - a string literal whose content is regex-shaped
 *     - a string literal handed to a regex CONSTRUCTOR
 *     - every other code token
 *
 *   Shape wins over position, so `'^(a+)+$'` is read as the pattern it is
 *   wherever it sits. Position covers what shape cannot: `RegExp`, `Regex::new`,
 *   `MustCompile`, and `compile` take the PATTERN as their argument, so that
 *   argument is pattern source however it reads — `'(.*)*'` is a hang whether or
 *   not it is anchored. `.test`, `.exec`, and `.replace` take the SUBJECT
 *   instead, which is why the constructor set here is narrower than
 *   `REGEX_CALL_RE`: a bolded note handed to one of those is the haystack.
 *
 *   The Zalgo, megaline, repeated-character, and entity-expansion detectors
 *   never read this normalization; they read the raw line. A token bomb is never
 *   excused by formatting.
 */

import { stripMarkdownEmphasisDelimiters } from './markdown-scan.mts'
import { isRegexLiteralLeader, isRegexSourceShaped } from './scan-context.mts'

export type CodeSegmentKind = 'prose' | 'verbatim'

export interface CodeSegment {
  readonly kind: CodeSegmentKind
  readonly text: string
}

export interface CodeSegmentOptions {
  // True → the line opens inside an unterminated `/* … */`, so its leading text
  // is comment prose up to the closer.
  blockComment?: boolean | undefined
}

export interface CodeSegmentScan {
  // True → a `/* … */` is still open at end of line, so the next line opens in
  // comment prose. That is the safe direction for a doc block.
  readonly blockComment: boolean
  readonly segments: CodeSegment[]
}

// A regex CONSTRUCTOR call opening, matched against the line text to the LEFT of
// a quote. Each of these APIs takes the pattern itself, so its argument stays
// verbatim no matter how the content reads. The trailing `r?` admits Rust's
// raw-string prefix.
const REGEX_CONSTRUCTOR_ARG_RE =
  /(?:\.(?:MustCompile|compile)|\bRegExp|\bRegex::new|\bRegexp|\bpreg_(?:match|match_all|replace|split))\s*\(\s*r?$/

// A regex literal's trailing flag letters.
const REGEX_FLAG_RE = /[dgimsuvy]/

const QUOTES = new Set(["'", '"', '`'])

/**
 * Index in `line` of the unescaped `quote` closing a literal that opened before
 * `from`, or `-1` when it never closes on this line. An unclosed quote is how
 * an apostrophe in comment prose and a multi-line template literal both read,
 * and the caller falls back to treating the quote as ordinary text.
 */
export function findStringLiteralClose(
  line: string,
  from: number,
  quote: string,
): number {
  const { length } = line
  let i = from
  while (i < length) {
    const ch = line[i]!
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) {
      return i
    }
    i += 1
  }
  return -1
}

/**
 * End index, exclusive, of the `/…/flags` regex literal opening at `openIndex`,
 * or `-1` when it never closes on this line. A bracket class is stepped over
 * whole so `[/]` does not close the literal early, the same allowance
 * `REGEX_LITERAL_RE` makes.
 */
export function findRegexLiteralEnd(line: string, openIndex: number): number {
  const { length } = line
  let i = openIndex + 1
  let inClass = false
  while (i < length) {
    const ch = line[i]!
    if (ch === '\\') {
      i += 2
      continue
    }
    if (inClass) {
      if (ch === ']') {
        inClass = false
      }
      i += 1
      continue
    }
    if (ch === '[') {
      inClass = true
      i += 1
      continue
    }
    if (ch === '/') {
      i += 1
      while (i < length && REGEX_FLAG_RE.test(line[i]!)) {
        i += 1
      }
      return i
    }
    i += 1
  }
  return -1
}

/**
 * True when the string literal opening at `quoteIndex` is a regex
 * constructor's argument, which makes its content pattern source whatever it
 * reads like.
 */
export function isRegexConstructorArgument(
  line: string,
  quoteIndex: number,
): boolean {
  return REGEX_CONSTRUCTOR_ARG_RE.test(line.slice(0, quoteIndex))
}

/**
 * Sink for one classified region of a line.
 */
type SegmentEmitter = (kind: CodeSegmentKind, text: string) => void

/**
 * Which comment the scanner is already inside when it reaches a position.
 */
interface CommentState {
  readonly blockComment: boolean
  readonly lineComment: boolean
}

/**
 * The comment delimiter opening or closing at `index`, or undefined when the
 * position carries none. `*`/`` only closes an open block; `//` and `/*` only
 * open outside a comment.
 */
function commentDelimiterAt(
  line: string,
  index: number,
  commentState: CommentState,
): string | undefined {
  if (commentState.blockComment) {
    return line.charCodeAt(index) === 42 /* '*' */ &&
      line.charCodeAt(index + 1) === 47 /* '/' */
      ? '*/'
      : undefined
  }
  if (commentState.lineComment || line.charCodeAt(index) !== 47 /* '/' */) {
    return undefined
  }
  const next = line[index + 1]
  if (next === '/') {
    return '//'
  }
  if (next === '*') {
    return '/*'
  }
  return undefined
}

/**
 * Emit the `/…/flags` regex literal opening at `index` and answer the index
 * just past it, or `-1` when the position opens no literal that closes on this
 * line. A regex literal keeps its bytes: what is written there is pattern
 * source.
 */
function emitRegexLiteralAt(
  line: string,
  index: number,
  emit: SegmentEmitter,
): number {
  if (
    line.charCodeAt(index) !== 47 /* '/' */ ||
    !isRegexLiteralLeader(index > 0 ? line[index - 1]! : '')
  ) {
    return -1
  }
  const end = findRegexLiteralEnd(line, index)
  if (end <= 0) {
    return -1
  }
  emit('verbatim', line.slice(index, end))
  return end
}

/**
 * Emit the string literal opening at `index` — quotes verbatim, body prose
 * unless its content is pattern source — and answer the index just past its
 * closing quote, or `-1` when the position opens no literal that closes on
 * this line. An apostrophe in comment prose reads that way.
 */
function emitStringLiteralAt(
  line: string,
  index: number,
  emit: SegmentEmitter,
): number {
  const quote = line[index]!
  if (!QUOTES.has(quote)) {
    return -1
  }
  const close = findStringLiteralClose(line, index + 1, quote)
  if (close <= 0) {
    return -1
  }
  const body = line.slice(index + 1, close)
  const pattern =
    isRegexSourceShaped(body) || isRegexConstructorArgument(line, index)
  emit('verbatim', quote)
  emit(pattern ? 'verbatim' : 'prose', body)
  emit('verbatim', quote)
  return close + 1
}

/**
 * `line` split into the regions that get emphasis-stripped and the regions that
 * keep their bytes, plus the block-comment state the next line inherits.
 */
export function splitCodeSegments(
  line: string,
  options?: CodeSegmentOptions | undefined,
): CodeSegmentScan {
  const opts = { __proto__: null, ...options } as CodeSegmentOptions
  const segments: CodeSegment[] = []
  const { length } = line
  let blockComment = opts.blockComment === true
  let lineComment = false
  let buffer = ''
  let bufferKind: CodeSegmentKind = 'verbatim'
  let i = 0

  function flush(): void {
    if (buffer) {
      segments.push({ kind: bufferKind, text: buffer })
      buffer = ''
    }
  }

  function emit(kind: CodeSegmentKind, text: string): void {
    if (!text) {
      return
    }
    if (kind !== bufferKind) {
      flush()
      bufferKind = kind
    }
    buffer += text
  }

  // Unclaimed text is prose inside a comment and code everywhere else.
  function defaultKind(): CodeSegmentKind {
    return blockComment || lineComment ? 'prose' : 'verbatim'
  }

  while (i < length) {
    const ch = line[i]!
    // An escape carries its escapee through as ordinary text, so `\'` never
    // opens a literal and `\*` keeps its mark.
    if (ch === '\\' && i + 1 < length) {
      emit(defaultKind(), line.slice(i, i + 2))
      i += 2
      continue
    }
    const delimiter = commentDelimiterAt(line, i, { blockComment, lineComment })
    if (delimiter !== undefined) {
      blockComment = delimiter === '/*'
      lineComment = lineComment || delimiter === '//'
      emit('verbatim', delimiter)
      i += 2
      continue
    }
    const regexEnd = emitRegexLiteralAt(line, i, emit)
    if (regexEnd > 0) {
      i = regexEnd
      continue
    }
    const literalEnd = emitStringLiteralAt(line, i, emit)
    if (literalEnd > 0) {
      i = literalEnd
      continue
    }
    emit(defaultKind(), ch)
    i += 1
  }
  flush()
  return { blockComment, segments }
}

/**
 * `lines` normalized for the pattern-shaped scan, one output line per input
 * line. Comment bodies and plain string literals lose their paired emphasis
 * delimiters; a regex literal, a regex-shaped literal, a constructor argument,
 * and every other code token pass through byte for byte.
 */
export function normalizeCodeForPatternScan(
  lines: readonly string[],
): string[] {
  const out: string[] = []
  let blockComment = false
  for (const line of lines) {
    const scan = splitCodeSegments(line, { blockComment })
    blockComment = scan.blockComment
    let text = ''
    for (const segment of scan.segments) {
      text +=
        segment.kind === 'prose'
          ? stripMarkdownEmphasisDelimiters(segment.text)
          : segment.text
    }
    out.push(text)
  }
  return out
}
