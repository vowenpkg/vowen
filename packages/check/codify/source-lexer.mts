/**
 * @file Single-pass O(n) JS/TS lexer for zero-false-positive Code-is-Law
 *   scanning and deterministic autofixes. Strips comments, string literals,
 *   template quasis (while preserving `${...}` expressions), and regex literals
 *   with exact character-offset and line-number preservation.
 */

import {
  isDigit,
  isIdentPart,
  isIdentStart,
  maskPreservingNewlines,
  scanQuotedStringEnd,
  scanRegexEnd,
} from './source-lexer-scanners.mts'

export type LexSpanKind =
  | 'line-comment'
  | 'block-comment'
  | 'string'
  | 'template-quasi'
  | 'regex'

export interface LexSpan {
  readonly kind: LexSpanKind
  readonly start: number
  readonly end: number
}

export interface LexedSource {
  readonly source: string
  readonly codeText: string
  readonly codeWithStrings: string
  readonly commentText: string
  readonly nonCodeSpans: readonly LexSpan[]
  readonly lineStarts: readonly number[]
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])
const PAREN_REGEX_KEYWORDS = new Set(['if', 'while', 'for', 'with'])
const LEX_MODE = Object.freeze({ CODE: 'code', TEMPLATE: 'template' })

type LexMode = (typeof LEX_MODE)[keyof typeof LEX_MODE]

interface LexState {
  readonly source: string
  readonly len: number
  readonly codeChunks: string[]
  readonly codeStrChunks: string[]
  readonly commentChunks: string[]
  readonly nonCodeSpans: LexSpan[]
  readonly lineStarts: number[]
  readonly templateBraceStack: number[]
  readonly parenAllowsRegexStack: boolean[]
  mode: LexMode
  canStartRegex: boolean
  afterDot: boolean
  lastKeyword: string
  index: number
}

function recordNewlines(state: LexState, start: number, end: number): void {
  for (let pos = start; pos < end; pos += 1) {
    if (state.source.charCodeAt(pos) === 10) {
      state.lineStarts.push(pos + 1)
    }
  }
}

function pushCode(state: LexState, text: string): void {
  state.codeChunks.push(text)
  state.codeStrChunks.push(text)
  state.commentChunks.push(maskPreservingNewlines(text))
}

function pushComment(
  state: LexState,
  kind: 'line-comment' | 'block-comment',
  start: number,
  end: number,
): void {
  const slice = state.source.slice(start, end)
  const masked = maskPreservingNewlines(slice)
  state.codeChunks.push(masked)
  state.codeStrChunks.push(masked)
  state.commentChunks.push(slice)
  state.nonCodeSpans.push({ kind, start, end })
  recordNewlines(state, start, end)
}

function scanTemplateStep(state: LexState): void {
  const { source, len } = state
  const start = state.index
  let i = start
  while (i < len) {
    const code = source.charCodeAt(i)
    if (code === 92) {
      i += i + 1 < len ? 2 : 1
      continue
    }
    if (code === 96) {
      const end = i + 1
      const slice = source.slice(start, end)
      state.codeChunks.push(
        `${maskPreservingNewlines(source.slice(start, i))}\``,
      )
      state.codeStrChunks.push(slice)
      state.commentChunks.push(maskPreservingNewlines(slice))
      state.nonCodeSpans.push({ kind: 'template-quasi', start, end })
      recordNewlines(state, start, end)
      state.index = end
      state.mode = LEX_MODE.CODE
      state.canStartRegex = false
      state.afterDot = false
      state.lastKeyword = ''
      return
    }
    if (code === 36 && i + 1 < len && source.charCodeAt(i + 1) === 123) {
      const exprStart = i + 2
      const slice = source.slice(start, exprStart)
      state.codeChunks.push(
        `${maskPreservingNewlines(source.slice(start, i))}\${`,
      )
      state.codeStrChunks.push(slice)
      state.commentChunks.push(maskPreservingNewlines(slice))
      if (i > start) {
        state.nonCodeSpans.push({ kind: 'template-quasi', start, end: i })
      }
      recordNewlines(state, start, exprStart)
      state.index = exprStart
      state.templateBraceStack.push(0)
      state.mode = LEX_MODE.CODE
      state.canStartRegex = true
      state.afterDot = false
      state.lastKeyword = ''
      return
    }
    i += 1
  }
  const slice = source.slice(start, len)
  state.codeChunks.push(maskPreservingNewlines(slice))
  state.codeStrChunks.push(slice)
  state.commentChunks.push(maskPreservingNewlines(slice))
  state.nonCodeSpans.push({ kind: 'template-quasi', start, end: len })
  recordNewlines(state, start, len)
  state.index = len
}

function scanSlashToken(state: LexState, next: number): boolean {
  const { source, len, index } = state
  if (next === 47) {
    const nl = source.indexOf('\n', index + 2)
    const end = nl === -1 ? len : nl
    pushComment(state, 'line-comment', index, end)
    state.index = end
    return true
  }
  if (next === 42) {
    const closeIdx = source.indexOf('*/', index + 2)
    const end = closeIdx === -1 ? len : closeIdx + 2
    pushComment(state, 'block-comment', index, end)
    state.index = end
    return true
  }
  if (state.canStartRegex) {
    const regexEnd = scanRegexEnd(source, index)
    if (regexEnd !== -1) {
      const slice = source.slice(index, regexEnd)
      const masked = `/${maskPreservingNewlines(source.slice(index + 1, regexEnd))}`
      state.codeChunks.push(masked)
      state.codeStrChunks.push(masked)
      state.commentChunks.push(maskPreservingNewlines(slice))
      state.nonCodeSpans.push({ kind: 'regex', start: index, end: regexEnd })
      state.index = regexEnd
      state.canStartRegex = false
      state.afterDot = false
      state.lastKeyword = ''
      return true
    }
  }
  return false
}

function scanStringToken(state: LexState, quoteCode: number): void {
  const { source, index } = state
  const end = scanQuotedStringEnd(source, index, quoteCode)
  const slice = source.slice(index, end)
  const closed = end > index + 1 && source.charCodeAt(end - 1) === quoteCode
  const quote = String.fromCharCode(quoteCode)
  const maskedCode = closed
    ? `${quote}${maskPreservingNewlines(source.slice(index + 1, end - 1))}${quote}`
    : `${quote}${maskPreservingNewlines(source.slice(index + 1, end))}`
  state.codeChunks.push(maskedCode)
  state.codeStrChunks.push(slice)
  state.commentChunks.push(maskPreservingNewlines(slice))
  state.nonCodeSpans.push({ kind: 'string', start: index, end })
  recordNewlines(state, index, end)
  state.index = end
  state.canStartRegex = false
  state.afterDot = false
  state.lastKeyword = ''
}

function scanWordOrNumber(state: LexState, code: number): boolean {
  const { source, len } = state
  if (isIdentStart(code)) {
    const start = state.index
    let i = start + 1
    while (i < len && isIdentPart(source.charCodeAt(i))) {
      i += 1
    }
    const word = source.slice(start, i)
    pushCode(state, word)
    state.index = i
    state.canStartRegex = !state.afterDot && REGEX_PREFIX_KEYWORDS.has(word)
    state.lastKeyword = state.afterDot ? '' : word
    state.afterDot = false
    return true
  }
  if (isDigit(code)) {
    const start = state.index
    let i = start + 1
    while (
      i < len &&
      (isIdentPart(source.charCodeAt(i)) || source.charCodeAt(i) === 46)
    ) {
      i += 1
    }
    pushCode(state, source.slice(start, i))
    state.index = i
    state.canStartRegex = false
    state.afterDot = false
    state.lastKeyword = ''
    return true
  }
  return false
}

function scanWhitespace(state: LexState): void {
  const { source, len } = state
  const start = state.index
  let i = start
  while (i < len) {
    const c = source.charCodeAt(i)
    if (c === 10) {
      state.lineStarts.push(i + 1)
      i += 1
    } else if (c === 32 || c === 9 || c === 13) {
      i += 1
    } else {
      break
    }
  }
  pushCode(state, source.slice(start, i))
  state.index = i
}

function scanBraceOrPunct(state: LexState, code: number, next: number): void {
  const stack = state.templateBraceStack
  if (code === 123) {
    if (stack.length > 0) {
      stack[stack.length - 1] = stack[stack.length - 1]! + 1
    }
    pushCode(state, '{')
    state.index += 1
    state.canStartRegex = true
    state.afterDot = false
    state.lastKeyword = ''
    return
  }
  if (code === 125) {
    if (stack.length > 0 && stack[stack.length - 1] === 0) {
      stack.pop()
      pushCode(state, '}')
      state.index += 1
      state.mode = LEX_MODE.TEMPLATE
      state.afterDot = false
      state.lastKeyword = ''
      return
    }
    if (stack.length > 0) {
      stack[stack.length - 1] = stack[stack.length - 1]! - 1
    }
    pushCode(state, '}')
    state.index += 1
    state.canStartRegex = true
    state.afterDot = false
    state.lastKeyword = ''
    return
  }
  if ((code === 43 && next === 43) || (code === 45 && next === 45)) {
    pushCode(state, state.source.slice(state.index, state.index + 2))
    state.index += 2
    state.canStartRegex = false
    state.afterDot = false
    state.lastKeyword = ''
    return
  }
  pushCode(state, state.source[state.index]!)
  state.index += 1
  if (code === 40) {
    state.parenAllowsRegexStack.push(
      PAREN_REGEX_KEYWORDS.has(state.lastKeyword),
    )
    state.canStartRegex = true
  } else if (code === 41) {
    state.canStartRegex = state.parenAllowsRegexStack.pop() ?? false
  } else {
    state.canStartRegex = code !== 93
  }
  state.afterDot = code === 46
  state.lastKeyword = ''
}

function scanCodeStep(state: LexState): void {
  const { source, len, index } = state
  const code = source.charCodeAt(index)
  const next = index + 1 < len ? source.charCodeAt(index + 1) : 0
  if (code === 47 && scanSlashToken(state, next)) {
    return
  }
  if (code === 39 || code === 34) {
    scanStringToken(state, code)
    return
  }
  if (code === 96) {
    pushCode(state, '`')
    state.index += 1
    state.mode = LEX_MODE.TEMPLATE
    return
  }
  if (scanWordOrNumber(state, code)) {
    return
  }
  if (code === 32 || code === 9 || code === 13 || code === 10) {
    scanWhitespace(state)
    return
  }
  scanBraceOrPunct(state, code, next)
}

export function lexSource(source: string): LexedSource {
  const state: LexState = {
    source,
    len: source.length,
    codeChunks: [],
    codeStrChunks: [],
    commentChunks: [],
    nonCodeSpans: [],
    lineStarts: [0],
    templateBraceStack: [],
    parenAllowsRegexStack: [],
    mode: LEX_MODE.CODE,
    canStartRegex: true,
    afterDot: false,
    lastKeyword: '',
    index: 0,
  }

  if (
    state.len >= 2 &&
    source.charCodeAt(0) === 35 &&
    source.charCodeAt(1) === 33
  ) {
    const nl = source.indexOf('\n', 2)
    const end = nl === -1 ? state.len : nl
    pushComment(state, 'line-comment', 0, end)
    state.index = end
  }

  while (state.index < state.len) {
    if (state.mode === LEX_MODE.TEMPLATE) {
      scanTemplateStep(state)
    } else {
      scanCodeStep(state)
    }
  }

  return {
    source,
    codeText: state.codeChunks.join(''),
    codeWithStrings: state.codeStrChunks.join(''),
    commentText: state.commentChunks.join(''),
    nonCodeSpans: state.nonCodeSpans,
    lineStarts: state.lineStarts,
  }
}

export function offsetToLine(
  lineStarts: readonly number[],
  offset: number,
): number {
  let lo = 0
  let hi = lineStarts.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lineStarts[mid]! <= offset) {
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return Math.max(1, hi + 1)
}

export function isOffsetInNonCode(
  spans: readonly LexSpan[],
  offset: number,
): boolean {
  let lo = 0
  let hi = spans.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const span = spans[mid]!
    if (offset < span.start) {
      hi = mid - 1
    } else if (offset >= span.end) {
      lo = mid + 1
    } else {
      return true
    }
  }
  return false
}
