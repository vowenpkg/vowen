/*
 * @file Detect whether the linted file is CommonJS or ES module syntax, so
 *   rules whose autofix is module-system-sensitive can opt out on the wrong
 *   side. Mirrors the upstream `@ultrathink/acorn` `detectSourceType` helper
 *   (see `lang/typescript/src/core/detect-source-type.ts` +
 *   `lang/rust/crates/core/src/detect_source_type.rs` +
 *   `lang/go/src/core/detect_source_type.go` +
 *   `lang/cpp/src/core/detect_source_type.hpp`). The implementation is
 *   duplicated here because the oxlint plugin must run with no cross-package
 *   imports — rules ship as standalone JS modules loaded by oxlint's JS-plugin
 *   interface. Drift watch: when the ultrathink helper changes, this copy must
 *   change in lock-step. Idea (modeled on standard-things/esm's compile-time
 *   hint pass — see `src/module/internal/compile.js` +
 *   `src/parse/find-indexes.js` in the esm@2d02f6df reference): _Don't_ parse
 *   the AST. Walk the source once with a small state machine that tracks string
 *   / template / comment / regex / brace nesting and inspects only DEPTH-0
 *   tokens. Function / class / block bodies are skipped via depth tracking — we
 *   never descend into them. Single linear pass, early exit on the first
 *   definitive ESM marker. Algorithm — same as Node's
 *   `--experimental-detect-module`:
 *
 *   1. Extension hint is authoritative for `.cjs` / `.cts` / `.mjs` / `.mts`.
 *   2. Package-type hint (`"module"` / `"commonjs"`) settles the `.js` / `.ts`
 *      ambiguous case.
 *   3. Top-level scan. ESM markers (`import`, `export`, `import.meta`, top-level
 *      `await`) take precedence over CJS markers (`require()`,
 *      `module.exports`, `exports.X`).
 *   4. Otherwise `'unknown'` — caller decides. Motivating incident: the
 *      `vowen/export-top-level-functions` autofix rewrote internal helpers in
 *      `acorn-bindgen.cjs`, wasm-bindgen output, from `function getObject(idx)
 *      { … }` to `export function getObject(idx) { … }`. The file's public
 *      surface is `module.exports = …` (CJS), so the rewritten `export`
 *      keywords made the file syntactically ESM and the first `require()` of it
 *      threw `SyntaxError: Unexpected token 'export'`.
 */

export type SourceTypeKind = 'cjs' | 'esm' | 'unknown'

export interface DetectSourceTypeHint {
  extension?: string | undefined
  packageType?: 'module' | 'commonjs' | undefined
}

const CJS_EXTENSIONS = new Set(['.cjs', '.cts'])
const ESM_EXTENSIONS = new Set(['.mjs', '.mts'])

// Tier-1 fast-reject. V8 JITs this alternation to a SIMD-friendly
// DFA; a file with none of these substrings can't possibly contain
// module syntax and skips the per-byte state machine entirely.
// Needles sorted alphanumerically; order doesn't change correctness.
const FAST_REJECT_RE =
  /\b(?:__dirname|__filename|await|export|exports|import|module|require)\b/

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_BANG = 33
const CHAR_DQUOTE = 34
const CHAR_HASH = 35
const CHAR_DOLLAR = 36
const CHAR_PERCENT = 37
const CHAR_AMP = 38
const CHAR_SQUOTE = 39
const CHAR_LPAREN = 40
const CHAR_RPAREN = 41
const CHAR_STAR = 42
const CHAR_PLUS = 43
const CHAR_COMMA = 44
const CHAR_MINUS = 45
const CHAR_DOT = 46
const CHAR_SLASH = 47
const CHAR_0 = 48
const CHAR_9 = 57
const CHAR_COLON = 58
const CHAR_SEMI = 59
const CHAR_LT = 60
const CHAR_EQ = 61
const CHAR_GT = 62
const CHAR_QUEST = 63
const CHAR_A = 65
const CHAR_Z = 90
const CHAR_LBRACKET = 91
const CHAR_BSLASH = 92
const CHAR_RBRACKET = 93
const CHAR_CARET = 94
const CHAR_UNDERSCORE = 95
const CHAR_BACKTICK = 96
const CHAR_a = 97
const CHAR_z = 122
const CHAR_LBRACE = 123
const CHAR_PIPE = 124
const CHAR_RBRACE = 125
const CHAR_TILDE = 126

function isIdentStart(ch: number): boolean {
  return (
    (ch >= CHAR_a && ch <= CHAR_z) ||
    (ch >= CHAR_A && ch <= CHAR_Z) ||
    ch === CHAR_UNDERSCORE ||
    ch === CHAR_DOLLAR
  )
}

function isIdentPart(ch: number): boolean {
  return (
    (ch >= CHAR_a && ch <= CHAR_z) ||
    (ch >= CHAR_A && ch <= CHAR_Z) ||
    (ch >= CHAR_0 && ch <= CHAR_9) ||
    ch === CHAR_UNDERSCORE ||
    ch === CHAR_DOLLAR
  )
}

/**
 * Build a byte-indexed membership table over the ASCII range.
 *
 * A table beats both a long `||` chain and a `Set`: one array index, no
 * hashing, and it is what keeps these predicates O(1) on a per-byte hot path.
 * Codes here are all ASCII punctuation, so 128 entries cover every input the
 * callers can produce.
 */
function charTable(codes: readonly number[]): Uint8Array {
  const table = new Uint8Array(128)
  for (let i = 0, { length } = codes; i < length; i += 1) {
    table[codes[i]!] = 1
  }
  return table
}

// A regex literal may start where an OPERAND may start. After any of these a
// `/` opens a regex; after an identifier, a literal, or a closing paren it is
// division.
const REGEX_START_CHARS = charTable([
  CHAR_AMP,
  CHAR_BANG,
  CHAR_CARET,
  CHAR_COLON,
  CHAR_COMMA,
  CHAR_EQ,
  CHAR_GT,
  CHAR_LBRACE,
  CHAR_LBRACKET,
  CHAR_LPAREN,
  CHAR_LT,
  CHAR_MINUS,
  CHAR_PERCENT,
  CHAR_PIPE,
  CHAR_PLUS,
  CHAR_QUEST,
  CHAR_RBRACE,
  CHAR_SEMI,
  CHAR_SLASH,
  CHAR_STAR,
  CHAR_TILDE,
])

function startsRegex(prevMeaningful: number): boolean {
  // 0 is start-of-input, where a regex is legal.
  return prevMeaningful === 0 || REGEX_START_CHARS[prevMeaningful] === 1
}

function matchAt(
  source: string,
  start: number,
  end: number,
  keyword: string,
): boolean {
  const klen = keyword.length
  if (end - start !== klen) {
    return false
  }
  for (let i = 0; i < klen; i += 1) {
    if (source.charCodeAt(start + i) !== keyword.charCodeAt(i)) {
      return false
    }
  }
  return true
}

// Bytes that prevent Automatic Semicolon Insertion when a newline follows, so
// the statement continues onto the next line. Mirrors the upstream
// detect-source-type.ts::continuesStatement.
const STATEMENT_CONTINUING_CHARS = charTable([
  CHAR_AMP,
  CHAR_BANG,
  CHAR_CARET,
  CHAR_COLON,
  CHAR_COMMA,
  CHAR_DOT,
  CHAR_EQ,
  CHAR_GT,
  CHAR_LBRACE,
  CHAR_LBRACKET,
  CHAR_LPAREN,
  CHAR_LT,
  CHAR_MINUS,
  CHAR_PERCENT,
  CHAR_PIPE,
  CHAR_PLUS,
  CHAR_QUEST,
  CHAR_SLASH,
  CHAR_STAR,
  CHAR_TILDE,
])

function continuesStatement(last: number): boolean {
  return STATEMENT_CONTINUING_CHARS[last] === 1
}

// Bracket pairs, as tables so the walkers below stay a dispatch. Depth is what
// keeps a nested function or object body from voting on the module's kind.
const OPEN_BRACKET_CHARS = charTable([CHAR_LBRACE, CHAR_LBRACKET, CHAR_LPAREN])

const CLOSE_BRACKET_CHARS = charTable([CHAR_RBRACE, CHAR_RBRACKET, CHAR_RPAREN])

function isWrapperName(source: string, start: number, end: number): boolean {
  return (
    matchAt(source, start, end, 'module') ||
    matchAt(source, start, end, 'exports') ||
    matchAt(source, start, end, 'require') ||
    matchAt(source, start, end, '__filename') ||
    matchAt(source, start, end, '__dirname')
  )
}

// Walk a const|let|var declaration starting at after (the byte just
// past the binder keyword). Returns true if any binding identifier
// is a CJS wrapper name. Handles simple / comma-separated /
// destructured binding shapes. Stops at `;` (depth 0) or at a
// newline where the previous meaningful byte does NOT continue the
// expression (ASI insertion). See continuesStatement.
function declarationDeclaresWrapper(
  source: string,
  after: number,
  length: number,
): boolean {
  let i = after
  let depth = 0
  let inInitializer = false
  let last = 0
  while (i < length) {
    const ch = source.charCodeAt(i)
    if (isHorizontalSpace(ch)) {
      i += 1
      continue
    }
    if (ch === CHAR_LF) {
      if (newlineEndsDeclaration(last, depth)) {
        return false
      }
      i += 1
      continue
    }
    const afterTrivia = skipTrivia(source, i, length)
    if (afterTrivia !== -1) {
      i = afterTrivia
      continue
    }
    const afterQuoted = skipDeclarationLiteral(source, i, length)
    if (afterQuoted !== -1) {
      i = afterQuoted
      last = ch
      continue
    }
    if (ch === CHAR_SEMI && depth === 0) {
      return false
    }
    if (depth === 0 && isDeclaratorSeparator(ch)) {
      // `=` opens an initializer, where a wrapper name is a USE rather than a
      // binding; `,` starts the next declarator and closes it again.
      inInitializer = ch === CHAR_EQ
      last = ch
      i += 1
      continue
    }
    const delta = bracketDelta(ch)
    if (delta !== 0) {
      depth = Math.max(0, depth + delta)
      last = ch
      i += 1
      continue
    }
    if (isIdentStart(ch)) {
      const start = i
      i = scanIdentifierEnd(source, i + 1, length)
      if (!inInitializer && bindsWrapperName(source, start, i, length, depth)) {
        return true
      }
      last = source.charCodeAt(i - 1)
      continue
    }
    last = ch
    i += 1
  }
  return false
}

/**
 * Whitespace that is NOT a newline. The declaration walker treats the two
 * apart, because a newline can end the statement through ASI.
 */
function isHorizontalSpace(ch: number): boolean {
  return ch === CHAR_SPACE || ch === CHAR_TAB || ch === CHAR_CR
}

/**
 * True when a newline ends the declaration through Automatic Semicolon
 * Insertion.
 *
 * `last === 0` means nothing meaningful has been seen yet, so the newline is
 * leading trivia rather than a statement end. Inside brackets a newline never
 * ends anything.
 */
function newlineEndsDeclaration(last: number, depth: number): boolean {
  return depth === 0 && last !== 0 && !continuesStatement(last)
}

/**
 * True for the two bytes that move a declaration between binding and
 * initializer position: `=` into an initializer, `,` back out to the next
 * declarator.
 */
function isDeclaratorSeparator(ch: number): boolean {
  return ch === CHAR_EQ || ch === CHAR_COMMA
}

/**
 * True when the identifier spanning [start, i) is a CJS wrapper name used as a
 * BINDING rather than as an object-pattern key.
 */
function bindsWrapperName(
  source: string,
  start: number,
  i: number,
  length: number,
  depth: number,
): boolean {
  return (
    !identifierIsPropertyKey(source, i, length, depth) &&
    isWrapperName(source, start, i)
  )
}

/**
 * Past a quoted or templated literal for the DECLARATION walker, or -1 when
 * the byte at `i` starts neither.
 *
 * No regex arm, unlike skipLiteral: this walker runs over a binding list,
 * where a `/` can only be division.
 */
function skipDeclarationLiteral(
  source: string,
  i: number,
  length: number,
): number {
  const ch = source.charCodeAt(i)
  if (ch === CHAR_DQUOTE || ch === CHAR_SQUOTE) {
    return skipQuotedRun(source, i + 1, length, ch)
  }
  if (ch === CHAR_BACKTICK) {
    return skipTemplateRun(source, i + 1, length)
  }
  return -1
}

/**
 * Past a template literal for the DECLARATION walker, opening backtick
 * consumed.
 *
 * Deliberately interpolation-unaware, unlike skipTemplateLiteral: this walker
 * only needs to reach the closing backtick, and a wrapper name inside `${…}`
 * is a use rather than a binding either way.
 */
function skipTemplateRun(source: string, i: number, length: number): number {
  let pos = i
  while (pos < length) {
    const ch = source.charCodeAt(pos)
    if (ch === CHAR_BSLASH) {
      pos += 2
      continue
    }
    if (ch === CHAR_BACKTICK) {
      return pos + 1
    }
    pos += 1
  }
  return pos
}

/**
 * True when the identifier ending at `i` is an object-pattern property KEY
 * rather than a binding name.
 *
 * `const { module: foo } = obj` binds `foo`; `module` is the source key, and
 * Node calls that file CJS. The discriminator is position: at depth > 0, an
 * identifier followed by `:` is a key. At depth 0 there is no pattern to be a
 * key of.
 */
function identifierIsPropertyKey(
  source: string,
  i: number,
  length: number,
  depth: number,
): boolean {
  if (depth === 0) {
    return false
  }
  const lookahead = skipWhitespace(source, i)
  return lookahead < length && source.charCodeAt(lookahead) === CHAR_COLON
}

function matchKeyword(source: string, pos: number, keyword: string): number {
  const { length } = source
  const klen = keyword.length
  if (pos + klen > length) {
    return -1
  }
  for (let i = 0; i < klen; i += 1) {
    if (source.charCodeAt(pos + i) !== keyword.charCodeAt(i)) {
      return -1
    }
  }
  const after = pos + klen
  if (after < length && isIdentPart(source.charCodeAt(after))) {
    return -1
  }
  return after
}

function skipWhitespace(source: string, pos: number): number {
  const { length } = source
  let i = pos
  while (i < length) {
    const c = source.charCodeAt(i)
    if (c === CHAR_SPACE || c === CHAR_TAB || c === CHAR_LF || c === CHAR_CR) {
      i += 1
      continue
    }
    break
  }
  return i
}

// Conservative remainder check used to short-circuit `cjs` after
// seeing a CJS marker. Returns true if `source.slice(pos)` MIGHT
// contain a new ESM marker. See upstream
// `lang/typescript/src/core/detect-source-type.ts` for rationale.
const ESM_ONLY_REMAINDER_RE_WH =
  /\b(?:__dirname|__filename|await|export|import)\b/g

function couldHaveEsmMarkerAfter(source: string, pos: number): boolean {
  ESM_ONLY_REMAINDER_RE_WH.lastIndex = pos
  if (ESM_ONLY_REMAINDER_RE_WH.exec(source) !== null) {
    return true
  }
  const hasBinder =
    source.indexOf('const', pos) !== -1 ||
    source.indexOf('let', pos) !== -1 ||
    source.indexOf('var', pos) !== -1
  if (!hasBinder) {
    return false
  }
  return (
    source.indexOf('module', pos) !== -1 ||
    source.indexOf('exports', pos) !== -1 ||
    source.indexOf('require', pos) !== -1
  )
}

type ScanMarker = 'esm' | 'cjs' | 'none'

// ── token skips ────────────────────────────────────────────────────────────
//
// Each of these consumes ONE token class and answers the index just past it,
// which is what lets the scanner loop below read as a dispatch rather than a
// hand-inlined tokenizer. The work each does is unchanged from when it was a
// branch of that loop. A skip never reads the marker state, so none of them
// can affect the esm/cjs verdict — they only move the cursor.

/**
 * Past a `//` line comment: to the newline, or to the end of input.
 */
function skipLineComment(source: string, i: number, length: number): number {
  const nl = source.indexOf('\n', i + 2)
  return nl === -1 ? length : nl
}

/**
 * Past a block comment. An unterminated one runs to the end of input, which
 * matches how a parser treats it rather than resuming mid-comment.
 */
function skipBlockComment(source: string, i: number, length: number): number {
  const end = source.indexOf('*/', i + 2)
  return end === -1 ? length : end + 2
}

/**
 * Past a `#!` line. Only ever at offset 0, which the caller checks.
 */
function skipHashBang(source: string, length: number): number {
  const nl = source.indexOf('\n', 2)
  return nl === -1 ? length : nl
}

/**
 * Past a single- or double-quoted string.
 *
 * The backslash count before a candidate closing quote decides it: an ODD
 * count means the quote is escaped and the search continues. Counting rather
 * than toggling is what makes an escaped backslash followed by a real closing
 * quote come out right.
 */
function skipStringLiteral(
  source: string,
  i: number,
  length: number,
  quote: number,
): number {
  const quoteStr = quote === CHAR_DQUOTE ? '"' : "'"
  let pos = i + 1
  while (pos < length) {
    const next = source.indexOf(quoteStr, pos)
    if (next === -1) {
      return length
    }
    let bs = 0
    let j = next - 1
    while (j >= i + 1 && source.charCodeAt(j) === CHAR_BSLASH) {
      bs += 1
      j -= 1
    }
    if ((bs & 1) === 0) {
      return next + 1
    }
    pos = next + 1
  }
  return pos
}

/**
 * Past a quoted run inside an interpolation, its opening quote consumed.
 *
 * A newline ends it: an unterminated string inside an interpolation must not
 * swallow the rest of the file.
 */
function skipQuotedRun(
  source: string,
  i: number,
  length: number,
  quote: number,
): number {
  let pos = i
  while (pos < length) {
    const ch = source.charCodeAt(pos)
    if (ch === CHAR_BSLASH) {
      pos += 2
      continue
    }
    if (ch === quote) {
      return pos + 1
    }
    if (ch === CHAR_LF) {
      return pos
    }
    pos += 1
  }
  return pos
}

/**
 * Past a template interpolation, its opening brace already consumed.
 *
 * Tracks brace depth so a nested object literal does not end it early, and
 * skips quoted strings so a brace inside one cannot move the depth.
 */
function skipInterpolation(source: string, i: number, length: number): number {
  let pos = i
  let depth = 1
  while (pos < length && depth > 0) {
    const ch = source.charCodeAt(pos)
    if (ch === CHAR_LBRACE) {
      depth += 1
    } else if (ch === CHAR_RBRACE) {
      depth -= 1
    } else if (ch === CHAR_DQUOTE || ch === CHAR_SQUOTE) {
      pos = skipQuotedRun(source, pos + 1, length, ch)
      continue
    }
    pos += 1
  }
  return pos
}

/**
 * Past a template literal, its opening backtick already consumed.
 */
function skipTemplateLiteral(
  source: string,
  i: number,
  length: number,
): number {
  let pos = i
  while (pos < length) {
    const ch = source.charCodeAt(pos)
    if (ch === CHAR_BSLASH) {
      pos += 2
      continue
    }
    if (ch === CHAR_BACKTICK) {
      return pos + 1
    }
    if (ch === CHAR_DOLLAR && source.charCodeAt(pos + 1) === CHAR_LBRACE) {
      pos = skipInterpolation(source, pos + 2, length)
      continue
    }
    pos += 1
  }
  return pos
}

/**
 * Past a regex literal and any flags, its opening slash already consumed.
 *
 * `inClass` is why a slash inside a character class does not close the
 * literal, and a newline ends the scan because a regex cannot span lines.
 */
function skipRegexLiteral(source: string, i: number, length: number): number {
  let pos = i
  let inClass = false
  while (pos < length) {
    const ch = source.charCodeAt(pos)
    if (ch === CHAR_BSLASH) {
      pos += 2
      continue
    }
    if (ch === CHAR_LBRACKET) {
      inClass = true
    } else if (ch === CHAR_RBRACKET) {
      inClass = false
    } else if (ch === CHAR_SLASH && !inClass) {
      pos += 1
      break
    } else if (ch === CHAR_LF) {
      break
    }
    pos += 1
  }
  while (pos < length && isIdentPart(source.charCodeAt(pos))) {
    pos += 1
  }
  return pos
}

/**
 * True for a decimal digit, the only byte that opens a numeric literal. A
 * leading `.` falls through to punctuation, same as upstream.
 */
function isDigit(ch: number): boolean {
  return ch >= CHAR_0 && ch <= CHAR_9
}

/**
 * How `ch` moves brace depth: +1 opening, -1 closing, 0 for anything else.
 *
 * Depth is what keeps a function or object body from voting on the module's
 * kind, and returning a delta lets both walkers adjust it in one branch
 * instead of a matched pair.
 */
function bracketDelta(ch: number): number {
  if (OPEN_BRACKET_CHARS[ch] === 1) {
    return 1
  }
  return CLOSE_BRACKET_CHARS[ch] === 1 ? -1 : 0
}

/**
 * Index just past an identifier whose first byte is already consumed.
 */
function scanIdentifierEnd(source: string, i: number, length: number): number {
  let pos = i
  while (pos < length && isIdentPart(source.charCodeAt(pos))) {
    pos += 1
  }
  return pos
}

/**
 * Past a numeric literal, including a decimal point, exponent marker, radix
 * prefix letter, and `_` separators.
 */
function skipNumericLiteral(source: string, i: number, length: number): number {
  let pos = i + 1
  while (pos < length) {
    const ch = source.charCodeAt(pos)
    if (
      (ch >= CHAR_0 && ch <= CHAR_9) ||
      ch === CHAR_DOT ||
      (ch >= CHAR_a && ch <= CHAR_z) ||
      (ch >= CHAR_A && ch <= CHAR_Z) ||
      ch === CHAR_UNDERSCORE
    ) {
      pos += 1
      continue
    }
    break
  }
  return pos
}

/**
 * True for whitespace the scanner passes over without recording a token.
 */
function isScanSkippable(ch: number): boolean {
  return (
    ch === CHAR_SPACE || ch === CHAR_TAB || ch === CHAR_LF || ch === CHAR_CR
  )
}

/**
 * Past a comment or a `#!` line, or -1 when the byte at `i` starts neither.
 *
 * Split from skipLiteral because trivia leaves `prevMeaningful` ALONE while a
 * literal sets it. Folding the two together would set it to `/` after a line
 * comment, and the next `/` would then read as a regex opener.
 *
 * MUST be tried before skipLiteral: `//` is a comment, not an empty regex.
 */
function skipTrivia(source: string, i: number, length: number): number {
  if (source.charCodeAt(i) === CHAR_SLASH) {
    const next = source.charCodeAt(i + 1)
    if (next === CHAR_SLASH) {
      return skipLineComment(source, i, length)
    }
    if (next === CHAR_STAR) {
      return skipBlockComment(source, i, length)
    }
    return -1
  }
  if (
    i === 0 &&
    source.charCodeAt(i) === CHAR_HASH &&
    source.charCodeAt(i + 1) === CHAR_BANG
  ) {
    return skipHashBang(source, length)
  }
  return -1
}

/**
 * Past a string, template, or regex literal, or -1 when the byte at `i` starts
 * none of them. The caller sets `prevMeaningful` to that byte on a hit.
 *
 * `prevMeaningful` is an input because a `/` is a regex opener only where an
 * operand may start; anywhere else it is division. See startsRegex.
 */
function skipLiteral(
  source: string,
  i: number,
  length: number,
  prevMeaningful: number,
): number {
  const ch = source.charCodeAt(i)
  if (ch === CHAR_DQUOTE || ch === CHAR_SQUOTE) {
    return skipStringLiteral(source, i, length, ch)
  }
  if (ch === CHAR_BACKTICK) {
    return skipTemplateLiteral(source, i + 1, length)
  }
  if (ch === CHAR_SLASH && startsRegex(prevMeaningful)) {
    return skipRegexLiteral(source, i + 1, length)
  }
  return -1
}

/**
 * What one TOP-LEVEL identifier says about the module's kind.
 *
 * `'esm'` is decisive and ends the scan. `'cjs'` is a hint the caller records
 * and keeps scanning on, because an ESM marker later in the file wins. `'none'`
 * means the word carries no signal.
 *
 * Only reached at brace depth 0, so `module` inside a function body cannot
 * vote. `i` is the index just past the word; `prevMeaningful` is the character
 * before it, which is how `foo.exports` is told from a bare `exports`.
 */
function classifyTopLevelWord(
  source: string,
  word: string,
  i: number,
  length: number,
  prevMeaningful: number,
): ScanMarker {
  if (ESM_WORDS.has(word)) {
    return classifyEsmWord(source, word, i, length)
  }
  if (CJS_WORDS.has(word)) {
    return classifyCjsWord(source, word, i, length, prevMeaningful)
  }
  return 'none'
}

const ESM_WORDS = new Set(['await', 'const', 'export', 'import', 'let', 'var'])

const CJS_WORDS = new Set(['exports', 'module', 'require'])

/**
 * The ESM-side verdict for a word ESM_WORDS already matched.
 */
function classifyEsmWord(
  source: string,
  word: string,
  i: number,
  length: number,
): ScanMarker {
  // `import` alone is ESM, but `import(` is a dynamic import CJS may use, and
  // `import.meta` is ESM-only. Both need the lookahead.
  if (word === 'import') {
    const after = skipWhitespace(source, i)
    if (after >= length) {
      return 'esm'
    }
    const ch = source.charCodeAt(after)
    if (ch === CHAR_LPAREN) {
      return 'none'
    }
    if (ch === CHAR_DOT) {
      const metaPos = skipWhitespace(source, after + 1)
      return matchKeyword(source, metaPos, 'meta') !== -1 ? 'esm' : 'none'
    }
    return 'esm'
  }
  if (word === 'await' || word === 'export') {
    return 'esm'
  }
  // const / let / var: walk the full declaration for wrapper-name bindings in
  // any position — simple, destructured, or comma-separated. A file that binds
  // `module` or `require` itself cannot be CJS, because those names are the
  // CJS wrapper's own parameters. See declarationDeclaresWrapper.
  return declarationDeclaresWrapper(source, i, length) ? 'esm' : 'none'
}

/**
 * The CJS-side verdict for a word CJS_WORDS already matched. A `'cjs'` here is
 * a hint, not a decision: a later ESM marker still wins.
 */
function classifyCjsWord(
  source: string,
  word: string,
  i: number,
  length: number,
  prevMeaningful: number,
): ScanMarker {
  const after = skipWhitespace(source, i)
  if (word === 'require') {
    // Only a CALL counts. A bare `require` reference is what an ESM shim does.
    return after < length && source.charCodeAt(after) === CHAR_LPAREN
      ? 'cjs'
      : 'none'
  }
  if (word === 'module') {
    if (after < length && source.charCodeAt(after) === CHAR_DOT) {
      const propPos = skipWhitespace(source, after + 1)
      return matchKeyword(source, propPos, 'exports') !== -1 ? 'cjs' : 'none'
    }
    return 'none'
  }
  // `exports`, and only unqualified: `foo.exports` is somebody's property.
  if (prevMeaningful === CHAR_DOT) {
    return 'none'
  }
  return after < length && source.charCodeAt(after) === CHAR_DOT
    ? 'cjs'
    : 'none'
}

export function scanTopLevelMarker(source: string): ScanMarker {
  let i = 0
  const { length } = source
  let depth = 0
  let prevMeaningful = 0
  // Also the short-circuit latch: the first CJS marker triggers one
  // couldHaveEsmMarkerAfter probe, and sawCjs staying true keeps it from
  // running again.
  let sawCjs = false

  while (i < length) {
    const ch = source.charCodeAt(i)

    if (isScanSkippable(ch)) {
      i += 1
      continue
    }

    // Comments and `#!` first: `//` is a comment, not an empty regex.
    const afterTrivia = skipTrivia(source, i, length)
    if (afterTrivia !== -1) {
      i = afterTrivia
      continue
    }

    const afterLiteral = skipLiteral(source, i, length, prevMeaningful)
    if (afterLiteral !== -1) {
      i = afterLiteral
      prevMeaningful = ch
      continue
    }

    const delta = bracketDelta(ch)
    if (delta !== 0) {
      depth = Math.max(0, depth + delta)
      prevMeaningful = ch
      i += 1
      continue
    }

    if (isIdentStart(ch)) {
      const start = i
      i = scanIdentifierEnd(source, i + 1, length)
      const verdict =
        depth === 0
          ? classifyTopLevelWord(
              source,
              source.slice(start, i),
              i,
              length,
              prevMeaningful,
            )
          : 'none'
      if (verdict === 'esm') {
        return 'esm'
      }
      // The short-circuit runs on the identifier that FIRST sets sawCjs and
      // never again: couldHaveEsmMarkerAfter searches the rest of the file, so
      // running it per identifier would make a CJS file quadratic.
      if (verdict === 'cjs' && !sawCjs) {
        sawCjs = true
        if (!couldHaveEsmMarkerAfter(source, i)) {
          return 'cjs'
        }
      }
      prevMeaningful = ch
      continue
    }

    if (isDigit(ch)) {
      i = skipNumericLiteral(source, i, length)
      prevMeaningful = ch
      continue
    }

    prevMeaningful = ch
    i += 1
  }

  return sawCjs ? 'cjs' : 'none'
}

export function detectSourceType(
  source: string,
  hint?: DetectSourceTypeHint | undefined,
): SourceTypeKind {
  if (hint?.extension) {
    const ext = hint.extension.toLowerCase()
    if (CJS_EXTENSIONS.has(ext)) {
      return 'cjs'
    }
    if (ESM_EXTENSIONS.has(ext)) {
      return 'esm'
    }
  }
  if (hint?.packageType === 'module') {
    return 'esm'
  }
  if (hint?.packageType === 'commonjs') {
    return 'cjs'
  }
  if (!source) {
    return 'unknown'
  }
  // Tier-1 fast reject (see FAST_REJECT_RE docs).
  if (!FAST_REJECT_RE.test(source)) {
    return 'unknown'
  }
  const marker = scanTopLevelMarker(source)
  if (marker === 'esm') {
    return 'esm'
  }
  if (marker === 'cjs') {
    return 'cjs'
  }
  return 'unknown'
}
