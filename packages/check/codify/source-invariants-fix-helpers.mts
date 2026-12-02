/**
 * @file Shared syntax-navigation, non-overlapping edit application, and
 *   unified-diff patch helpers for deterministic source-invariant codemods.
 */

import { offsetToLine } from './source-lexer.mts'
import type { SourceInvariantRuleId } from './source-invariants-rules.mts'

export interface AppliedSourceFix {
  readonly rule: SourceInvariantRuleId
  readonly line: number
  readonly before: string
  readonly after: string
}

export interface SkippedSourceFix {
  readonly rule: SourceInvariantRuleId
  readonly line: number
  readonly reason: string
}

export interface SourceFixResult {
  readonly file: string
  readonly changed: boolean
  readonly output: string
  readonly fixes: readonly AppliedSourceFix[]
  readonly skipped: readonly SkippedSourceFix[]
  readonly patch?: string
}

export interface TextEdit {
  readonly start: number
  readonly end: number
  readonly replacement: string
  readonly rule: SourceInvariantRuleId
  readonly allowStringStart?: boolean
}

export function findBalancedClose(
  codeText: string,
  openIdx: number,
  openCh: string,
  closeCh: string,
): number {
  let depth = 0
  const len = codeText.length
  for (let i = openIdx; i < len; i += 1) {
    const ch = codeText[i]!
    if (ch === openCh) {
      depth += 1
    } else if (ch === closeCh) {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

export function hasTopLevelComma(codeSlice: string): boolean {
  let depth = 0
  const len = codeSlice.length
  for (let i = 0; i < len; i += 1) {
    const ch = codeSlice[i]!
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1
    } else if (ch === ',' && depth === 0) {
      return true
    }
  }
  return false
}

export function skipWsBackward(text: string, fromIdx: number): number {
  let i = fromIdx
  while (i >= 0) {
    const code = text.charCodeAt(i)
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      i -= 1
    } else {
      break
    }
  }
  return i
}

const EXPR_PREFIX_CHARS = new Set([
  '=',
  '(',
  '[',
  ',',
  ':',
  '?',
  '&',
  '|',
  '+',
  '!',
])
const EXPR_PREFIX_WORDS = new Set([
  'return',
  'await',
  'yield',
  'throw',
  'export',
  'default',
])
const UNARY_PREFIX_WORDS = new Set([
  'return',
  'throw',
  'case',
  'await',
  'yield',
  'typeof',
])
const HIGHER_PRECEDENCE_UNARY_WORDS = new Set([
  'await',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
])
const METHOD_MODIFIER_WORDS = new Set([
  'function',
  'async',
  'static',
  'get',
  'set',
  'public',
  'private',
  'protected',
  'override',
  'abstract',
])
const TERNARY_BOUNDARY_WORDS = new Set([
  'return',
  'throw',
  'yield',
  'export',
  'default',
  'case',
])

function readWordBackward(text: string, endIdx: number): string {
  let wStart = endIdx
  while (wStart > 0 && /[A-Za-z0-9_$]/u.test(text[wStart - 1]!)) {
    wStart -= 1
  }
  return text.slice(wStart, endIdx + 1)
}

function skipBalancedGroupBackward(codeText: string, closeIdx: number): number {
  const ch = codeText[closeIdx]!
  const openCh = ch === ')' ? '(' : '['
  let depth = 1
  let i = closeIdx - 1
  while (i >= 0 && depth > 0) {
    const cur = codeText[i]!
    if (cur === ch) {
      depth += 1
    } else if (cur === openCh) {
      depth -= 1
    }
    i -= 1
  }
  return depth === 0 ? i : -2
}

function stepBackwardPastGroup(
  codeText: string,
  closeIdx: number,
): {
  start: number
  nextIdx: number
} | null {
  const before = skipBalancedGroupBackward(codeText, closeIdx)
  if (before === -2) {
    return null
  }
  const start = before + 1
  const prev = skipWsBackward(codeText, before)
  if (
    prev >= 0 &&
    codeText[prev] === '.' &&
    prev > 0 &&
    codeText[prev - 1] === '?'
  ) {
    return { start, nextIdx: skipWsBackward(codeText, prev - 2) }
  }
  if (prev >= 0 && /[A-Za-z0-9_$)\]]/u.test(codeText[prev]!)) {
    return { start, nextIdx: prev }
  }
  return { start, nextIdx: -1 }
}

export function findPrimaryExprStartBackward(
  codeText: string,
  endExclusive: number,
): number {
  let i = skipWsBackward(codeText, endExclusive - 1)
  if (i < 0) {
    return -1
  }
  let start = -1
  while (i >= 0) {
    const ch = codeText[i]!
    if (ch === ')' || ch === ']') {
      const stepped = stepBackwardPastGroup(codeText, i)
      if (!stepped) {
        return -1
      }
      start = stepped.start
      if (stepped.nextIdx >= 0) {
        i = stepped.nextIdx
        continue
      }
      break
    }
    if (!/[A-Za-z0-9_$]/u.test(ch)) {
      break
    }
    while (i >= 0 && /[A-Za-z0-9_$]/u.test(codeText[i]!)) {
      i -= 1
    }
    start = i + 1
    const beforeIdent = skipWsBackward(codeText, i)
    if (beforeIdent >= 0 && codeText[beforeIdent] === '.') {
      const step = beforeIdent > 0 && codeText[beforeIdent - 1] === '?' ? 2 : 1
      i = skipWsBackward(codeText, beforeIdent - step)
      continue
    }
    break
  }
  return start
}

export function isUnaryPrefixPosition(codeText: string, pos: number): boolean {
  const prev = skipWsBackward(codeText, pos - 1)
  if (prev < 0) {
    return true
  }
  const ch = codeText[prev]!
  if (/[A-Za-z0-9_$]/u.test(ch)) {
    return UNARY_PREFIX_WORDS.has(readWordBackward(codeText, prev))
  }
  if (
    (ch === '+' && prev > 0 && codeText[prev - 1] === '+') ||
    (ch === '-' && prev > 0 && codeText[prev - 1] === '-')
  ) {
    return false
  }
  return ch !== ')' && ch !== ']' && ch !== "'" && ch !== '"' && ch !== '`'
}

export function isPrecededByHigherPrecedenceUnary(
  codeText: string,
  exprStart: number,
): boolean {
  const prev = skipWsBackward(codeText, exprStart - 1)
  if (prev < 0) {
    return false
  }
  const ch = codeText[prev]!
  if (ch === '!' || ch === '~' || ch === '+' || ch === '-') {
    return true
  }
  if (/[A-Za-z0-9_$]/u.test(ch)) {
    return HIGHER_PRECEDENCE_UNARY_WORDS.has(readWordBackward(codeText, prev))
  }
  return false
}

export function isMethodOrFunctionDeclaration(
  codeText: string,
  fnStart: number,
  openParen: number,
): boolean {
  const prev = skipWsBackward(codeText, fnStart - 1)
  if (prev >= 0) {
    const ch = codeText[prev]!
    if (ch === '*') {
      return true
    }
    if (
      /[A-Za-z0-9_$]/u.test(ch) &&
      METHOD_MODIFIER_WORDS.has(readWordBackward(codeText, prev))
    ) {
      return true
    }
  }
  const closeParen = findBalancedClose(codeText, openParen, '(', ')')
  if (closeParen === -1) {
    return false
  }
  const after = codeText.slice(closeParen + 1)
  return /^[ \t]*(?::[^;{}\n]+)?[ \t]*\{/u.test(after)
}

const SIMPLE_TERNARY_BOUNDARY_CHARS = new Set([';', ',', '(', '[', '{', ':'])
const NON_ASSIGN_EQ_PREV = new Set(['=', '!', '<', '>'])
const OPEN_GROUP_CHARS = new Set(['(', '[', '{'])
const CLOSE_GROUP_CHARS = new Set([')', ']', '}'])

function isTernaryBoundaryChar(codeText: string, i: number): boolean {
  const ch = codeText[i]!
  if (SIMPLE_TERNARY_BOUNDARY_CHARS.has(ch)) {
    return true
  }
  if (ch === '>' && i > 0 && codeText[i - 1] === '=') {
    return true
  }
  if (ch === '=') {
    const next = codeText[i + 1]
    const prev = codeText[i - 1]
    return next !== '=' && next !== '>' && !NON_ASSIGN_EQ_PREV.has(prev ?? '')
  }
  return false
}

export function findTernaryConditionStart(
  codeText: string,
  qPos: number,
): number {
  const lineStart = codeText.lastIndexOf('\n', qPos) + 1
  let depth = 0
  let i = qPos - 1
  while (i >= lineStart) {
    const ch = codeText[i]!
    if (CLOSE_GROUP_CHARS.has(ch)) {
      depth += 1
      i -= 1
      continue
    }
    if (OPEN_GROUP_CHARS.has(ch)) {
      if (depth === 0) {
        return i + 1
      }
      depth -= 1
      i -= 1
      continue
    }
    if (depth === 0) {
      if (ch === '?') {
        return -1
      }
      if (isTernaryBoundaryChar(codeText, i)) {
        return i + 1
      }
      if (/[A-Za-z0-9_$]/u.test(ch)) {
        const word = readWordBackward(codeText, i)
        if (TERNARY_BOUNDARY_WORDS.has(word)) {
          return i + 1
        }
        i -= word.length
        continue
      }
    }
    i -= 1
  }
  return depth === 0 ? lineStart : -1
}

export function isPureTopLevelComparison(codeSlice: string): boolean {
  let depth = 0
  let hasComparison = false
  for (let i = 0, { length } = codeSlice; i < length; i += 1) {
    const ch = codeSlice[i]!
    if (OPEN_GROUP_CHARS.has(ch)) {
      depth += 1
    } else if (CLOSE_GROUP_CHARS.has(ch)) {
      depth -= 1
    } else if (depth === 0) {
      const pair = codeSlice.slice(i, i + 2)
      if (pair === '&&' || pair === '||' || pair === '??') {
        return false
      }
      if (pair === '==' || pair === '!=' || ch === '<' || ch === '>') {
        hasComparison = true
      }
    }
  }
  return hasComparison
}

export function isExpressionContextBefore(
  codeText: string,
  exprStart: number,
): boolean {
  const prev = skipWsBackward(codeText, exprStart - 1)
  if (prev < 0) {
    return false
  }
  const ch = codeText[prev]!
  if (EXPR_PREFIX_CHARS.has(ch)) {
    return true
  }
  if (ch === '.' && codeText.slice(Math.max(0, prev - 2), prev + 1) === '...') {
    return true
  }
  if (ch === '>' && prev > 0 && codeText[prev - 1] === '=') {
    return true
  }
  return /[A-Za-z0-9_$]/u.test(ch)
    ? EXPR_PREFIX_WORDS.has(readWordBackward(codeText, prev))
    : false
}

export function applyNonOverlappingEdits(
  source: string,
  lineStarts: readonly number[],
  edits: readonly TextEdit[],
): { output: string; applied: AppliedSourceFix[] } {
  const sorted = [...edits].toSorted(
    (a, b) => a.start - b.start || a.end - b.end,
  )
  const accepted: TextEdit[] = []
  let lastEnd = -1
  for (let i = 0, { length } = sorted; i < length; i += 1) {
    const edit = sorted[i]!
    if (edit.start >= lastEnd) {
      accepted.push(edit)
      lastEnd = edit.end
    }
  }
  const applied: AppliedSourceFix[] = []
  let output = source
  for (let i = accepted.length - 1; i >= 0; i -= 1) {
    const edit = accepted[i]!
    const before = source.slice(edit.start, edit.end)
    output = `${output.slice(0, edit.start)}${edit.replacement}${output.slice(edit.end)}`
    applied.push({
      rule: edit.rule,
      line: offsetToLine(lineStarts, edit.start),
      before,
      after: edit.replacement,
    })
  }
  return { output, applied: applied.toReversed() }
}

export function buildUnifiedPatch(
  filePath: string,
  before: string,
  after: string,
): string {
  if (before === after) {
    return ''
  }
  const aLines = before.split('\n')
  const bLines = after.split('\n')
  const maxLen = Math.max(aLines.length, bLines.length)
  let firstDiff = 0
  while (firstDiff < maxLen && aLines[firstDiff] === bLines[firstDiff]) {
    firstDiff += 1
  }
  let aEnd = aLines.length - 1
  let bEnd = bLines.length - 1
  while (
    aEnd >= firstDiff &&
    bEnd >= firstDiff &&
    aLines[aEnd] === bLines[bEnd]
  ) {
    aEnd -= 1
    bEnd -= 1
  }
  const ctxStart = Math.max(0, firstDiff - 2)
  const aCtxEnd = Math.min(aLines.length - 1, aEnd + 2)
  const bCtxEnd = Math.min(bLines.length - 1, bEnd + 2)
  const aCount = aCtxEnd - ctxStart + 1
  const bCount = bCtxEnd - ctxStart + 1
  const lines: string[] = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${ctxStart + 1},${aCount} +${ctxStart + 1},${bCount} @@`,
  ]
  for (let i = ctxStart; i < firstDiff; i += 1) {
    lines.push(` ${aLines[i]!}`)
  }
  for (let i = firstDiff; i <= aEnd; i += 1) {
    lines.push(`-${aLines[i]!}`)
  }
  for (let i = firstDiff; i <= bEnd; i += 1) {
    lines.push(`+${bLines[i]!}`)
  }
  for (let i = aEnd + 1; i <= aCtxEnd; i += 1) {
    lines.push(` ${aLines[i]!}`)
  }
  return `${lines.join('\n')}\n`
}
