/**
 * @file Deterministic, lexer-aware mechanical autofix codemods for safe
 *   authored-source Code-is-Law invariants. Never rewrites inside comments,
 *   strings, template quasis, or regex literals.
 */

import { isOffsetInNonCode, lexSource, offsetToLine } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'
import type { SourceInvariantRuleId } from './source-invariants-rules.mts'
import { collectPass3Edits } from './source-invariants-fix-extra.mts'
import {
  applyNonOverlappingEdits,
  buildUnifiedPatch,
  findBalancedClose,
  findPrimaryExprStartBackward,
  findTernaryConditionStart,
  hasTopLevelComma,
  isExpressionContextBefore,
  isMethodOrFunctionDeclaration,
  isPrecededByHigherPrecedenceUnary,
  isPureTopLevelComparison,
  isUnaryPrefixPosition,
} from './source-invariants-fix-helpers.mts'
import type {
  AppliedSourceFix,
  SkippedSourceFix,
  SourceFixResult,
  TextEdit,
} from './source-invariants-fix-helpers.mts'

export { buildUnifiedPatch }
export type { AppliedSourceFix, SkippedSourceFix, SourceFixResult }

const SIMPLE_RECEIVER_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u
const ITERATOR_NAME_RE = /(?:Set|Map|Iterator|Entries|Keys|Values)$/u
const SIMPLE_IDENT_RE = /^[A-Za-z_$][\w$]*$/u
const NON_ARRAY_DECL_RE =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*(?:Readonly)?(?:Set|Map|Iterable|IterableIterator|AsyncIterable|Headers|URLSearchParams|FormData|NodeList)\b|=\s*new\s+(?:Set|Map|WeakSet|WeakMap|Headers|URLSearchParams|FormData)\s*[<(])/gu
const NON_ARRAY_PARAM_RE =
  /\b([A-Za-z_$][\w$]*)\s*\??\s*:\s*(?:Readonly)?(?:Set|Map|Iterable|IterableIterator|AsyncIterable|Headers|URLSearchParams|FormData|NodeList)\b/gu
const REPLACE_DOLLAR_LITERAL_RE =
  /^(?:['"`])[\s\S]*\$(?:[$&`']|\d|<)[\s\S]*(?:['"`])$/u

function collectNonArrayIdentifiers(codeText: string): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const m of codeText.matchAll(NON_ARRAY_DECL_RE)) {
    ids.add(m[1]!)
  }
  for (const m of codeText.matchAll(NON_ARRAY_PARAM_RE)) {
    ids.add(m[1]!)
  }
  return ids
}

function collectDateAndGlobalEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  const { codeText } = lexed
  const dateRe =
    /\bnew\s+Date\s*\(\s*\)\.getTime\s*\(\s*\)|\+\s*new\s+Date\s*\(\s*\)/gu
  for (const match of codeText.matchAll(dateRe)) {
    const start = match.index
    const raw = match[0]
    if (raw.startsWith('+') && !isUnaryPrefixPosition(codeText, start)) {
      continue
    }
    edits.push({
      start,
      end: start + raw.length,
      replacement: 'Date.now()',
      rule: 'no-new-date-gettime',
    })
  }

  const globalNumRe = /(?<![\w.$])(parseInt|parseFloat|isNaN|isFinite)\s*\(/gu
  for (const match of codeText.matchAll(globalNumRe)) {
    const start = match.index
    const fnName = match[1]!
    const openParen = start + match[0].length - 1
    if (isMethodOrFunctionDeclaration(codeText, start, openParen)) {
      continue
    }
    const rule: SourceInvariantRuleId =
      fnName === 'parseInt' || fnName === 'parseFloat'
        ? 'no-global-parseint-parsefloat'
        : 'no-global-isnan-isfinite'
    edits.push({
      start,
      end: start + fnName.length,
      replacement: `Number.${fnName}`,
      rule,
    })
  }
}

function collectSortReverseEdits(
  lexed: LexedSource,
  edits: TextEdit[],
  skipped: SkippedSourceFix[],
): void {
  const { codeText, source, lineStarts } = lexed
  const re = /\.(sort|reverse)\s*\(/gu
  for (const match of codeText.matchAll(re)) {
    const dotPos = match.index
    const method = match[1] as 'sort' | 'reverse'
    const rule: SourceInvariantRuleId =
      method === 'sort' ? 'no-inplace-sort' : 'no-inplace-reverse'
    const recvEnd =
      dotPos > 0 && codeText[dotPos - 1] === '?' ? dotPos - 1 : dotPos
    const recvStart = findPrimaryExprStartBackward(codeText, recvEnd)
    const receiverText =
      recvStart >= 0 ? source.slice(recvStart, recvEnd).trim() : ''
    const isFreshCopy =
      receiverText.startsWith('[') ||
      /\.slice\s*\(\s*\)$/u.test(receiverText) ||
      /Array\.from\s*\(/u.test(receiverText)
    if (
      recvStart >= 0 &&
      (isFreshCopy || isExpressionContextBefore(codeText, recvStart))
    ) {
      const replacement = method === 'sort' ? '.toSorted' : '.toReversed'
      edits.push({
        start: dotPos,
        end: dotPos + 1 + method.length,
        replacement,
        rule,
      })
    } else {
      skipped.push({
        rule,
        line: offsetToLine(lineStarts, dotPos),
        reason: `Standalone mutating .${method}() discards return value; assign .${method === 'sort' ? 'toSorted' : 'toReversed'}() explicitly.`,
      })
    }
  }
}

function collectSplitJoinEdits(
  lexed: LexedSource,
  edits: TextEdit[],
  skipped: SkippedSourceFix[],
): void {
  const { codeText, source, lineStarts } = lexed
  const splitRe = /\.split\s*\(/gu
  for (const match of codeText.matchAll(splitRe)) {
    const start = match.index
    const openSplit = start + match[0].length - 1
    const closeSplit = findBalancedClose(codeText, openSplit, '(', ')')
    if (closeSplit === -1) {
      continue
    }
    const afterSplit = codeText.slice(closeSplit + 1)
    const joinMatch = /^\s*\.join\s*\(/u.exec(afterSplit)
    if (!joinMatch) {
      continue
    }
    const openJoin = closeSplit + 1 + joinMatch[0].length - 1
    const closeJoin = findBalancedClose(codeText, openJoin, '(', ')')
    if (closeJoin === -1) {
      continue
    }
    const splitArgCode = codeText.slice(openSplit + 1, closeSplit)
    const joinArgCode = codeText.slice(openJoin + 1, closeJoin)
    const splitArgRaw = source.slice(openSplit + 1, closeSplit).trim()
    const joinArgRaw = source.slice(openJoin + 1, closeJoin).trim()
    if (
      !splitArgRaw ||
      !joinArgRaw ||
      hasTopLevelComma(splitArgCode) ||
      hasTopLevelComma(joinArgCode) ||
      splitArgCode.trim().startsWith('/') ||
      splitArgRaw.startsWith('/') ||
      /\bRegExp\s*\(/u.test(splitArgCode) ||
      REPLACE_DOLLAR_LITERAL_RE.test(joinArgRaw)
    ) {
      skipped.push({
        rule: 'no-split-join-replace',
        line: offsetToLine(lineStarts, start),
        reason:
          'Skipped .split().join() autofix for regex, multi-argument split, or $-pattern replacement.',
      })
      continue
    }
    edits.push({
      start,
      end: closeJoin + 1,
      replacement: `.replaceAll(${splitArgRaw}, ${joinArgRaw})`,
      rule: 'no-split-join-replace',
    })
  }
}

function collectInstanceofArrayEdits(
  lexed: LexedSource,
  edits: TextEdit[],
  skipped: SkippedSourceFix[],
): void {
  const { codeText, source, lineStarts } = lexed
  const re = /\binstanceof\s+Array\b/gu
  for (const match of codeText.matchAll(re)) {
    const kwStart = match.index
    const kwEnd = kwStart + match[0].length
    const lhsStart = findPrimaryExprStartBackward(codeText, kwStart)
    if (lhsStart < 0) {
      skipped.push({
        rule: 'no-instanceof-array',
        line: offsetToLine(lineStarts, kwStart),
        reason: 'Could not safely isolate LHS expression for instanceof Array.',
      })
      continue
    }
    if (isPrecededByHigherPrecedenceUnary(codeText, lhsStart)) {
      skipped.push({
        rule: 'no-instanceof-array',
        line: offsetToLine(lineStarts, kwStart),
        reason:
          'Skipped instanceof Array with preceding unary/new/await operator; wrap explicitly.',
      })
      continue
    }
    const lhs = source.slice(lhsStart, kwStart).trim()
    edits.push({
      start: lhsStart,
      end: kwEnd,
      replacement: `Array.isArray(${lhs})`,
      rule: 'no-instanceof-array',
    })
  }
}

function parseForEachCallback(
  callbackCode: string,
  callbackRaw: string,
): {
  itemName: string
  indexName?: string
  bodyKind: 'block' | 'expr'
  body: string
  bodyCode: string
} | null {
  if (hasTopLevelComma(callbackCode)) {
    return null
  }
  const leadLen = callbackCode.length - callbackCode.trimStart().length
  const trailLen = callbackCode.length - callbackCode.trimEnd().length
  const endOffset = callbackCode.length - trailLen
  if (
    leadLen >= endOffset ||
    callbackRaw.slice(0, leadLen).trim().length > 0 ||
    callbackRaw.slice(endOffset).trim().length > 0
  ) {
    return null
  }
  const trimmedCode = callbackCode.slice(leadLen, endOffset)
  const trimmedRaw = callbackRaw.slice(leadLen, endOffset)
  if (trimmedCode.startsWith('async')) {
    return null
  }
  const arrowMatch =
    /^(?:\(\s*([A-Za-z_$][\w$]*)(?:\s*,\s*([A-Za-z_$][\w$]*))?\s*\)|([A-Za-z_$][\w$]*))\s*=>\s*/u.exec(
      trimmedCode,
    )
  if (!arrowMatch) {
    return null
  }
  const itemName = arrowMatch[1] ?? arrowMatch[3]!
  const indexName = arrowMatch[2]
  if (!SIMPLE_IDENT_RE.test(itemName)) {
    return null
  }
  const bodyCode = trimmedCode.slice(arrowMatch[0].length)
  const bodyRaw = trimmedRaw.slice(arrowMatch[0].length)
  if (/\breturn\b/u.test(bodyCode)) {
    return null
  }
  if (bodyCode.startsWith('{') && bodyCode.endsWith('}')) {
    if (!bodyRaw.startsWith('{') || !bodyRaw.endsWith('}')) {
      return null
    }
    return {
      itemName,
      indexName,
      bodyKind: 'block',
      body: bodyRaw.slice(1, -1),
      bodyCode,
    }
  }
  return { itemName, indexName, bodyKind: 'expr', body: bodyRaw, bodyCode }
}

function pickLoopVars(
  receiver: string,
  itemName: string,
  indexName: string | undefined,
  bodyCode: string,
): { idxVar: string; lenDecl: string; lenVar: string } {
  const receiverRoot = receiver.split('.')[0]!
  const usesIdent = (name: string): boolean =>
    name === itemName ||
    name === indexName ||
    name === receiverRoot ||
    new RegExp(`\\b${name}\\b`, 'u').test(bodyCode)

  let lenVar = 'length'
  let lenDecl = '{ length }'
  if (usesIdent('length')) {
    lenVar = usesIdent('len') ? 'arrLen' : 'len'
    lenDecl = `{ length: ${lenVar} }`
  }

  let idxVar = indexName ?? 'i'
  if (!indexName) {
    const candidates = ['i', 'idx', 'k', 'index']
    for (let c = 0, { length } = candidates; c < length; c += 1) {
      const cand = candidates[c]!
      if (cand !== lenVar && !usesIdent(cand)) {
        idxVar = cand
        break
      }
    }
  }
  return { idxVar, lenDecl, lenVar }
}

function collectForEachEdits(
  lexed: LexedSource,
  edits: TextEdit[],
  skipped: SkippedSourceFix[],
): void {
  const { codeText, source, lineStarts } = lexed
  const nonArrayIds = collectNonArrayIdentifiers(codeText)
  const re = /^[ \t]*([A-Za-z_$][\w$.]*)\.forEach\s*\(/gmu
  for (const match of codeText.matchAll(re)) {
    const lineStart = match.index
    const rawLinePrefix = source.slice(lineStart, lineStart + match[0].length)
    const indentMatch = /^([ \t]*)/u.exec(rawLinePrefix)
    const indent = indentMatch ? indentMatch[1]! : ''
    const receiver = match[1]!
    const receiverRoot = receiver.split('.')[0]!
    const openParen = lineStart + match[0].length - 1
    const closeParen = findBalancedClose(codeText, openParen, '(', ')')
    if (closeParen === -1) {
      continue
    }
    const afterClose = codeText.slice(closeParen + 1)
    const trailMatch = /^[ \t]*;?[ \t]*(?=\r?\n|$)/u.exec(afterClose)
    if (
      !trailMatch ||
      !SIMPLE_RECEIVER_RE.test(receiver) ||
      ITERATOR_NAME_RE.test(receiver) ||
      nonArrayIds.has(receiverRoot)
    ) {
      skipped.push({
        rule: 'no-foreach-loop',
        line: offsetToLine(lineStarts, lineStart),
        reason:
          'Skipped non-trivial or Set/Map .forEach(); convert manually to cached-length indexed for or for..of.',
      })
      continue
    }
    const cbCode = codeText.slice(openParen + 1, closeParen)
    const cbRaw = source.slice(openParen + 1, closeParen)
    const parsed = parseForEachCallback(cbCode, cbRaw)
    if (
      !parsed ||
      parsed.itemName === receiverRoot ||
      parsed.indexName === receiverRoot
    ) {
      skipped.push({
        rule: 'no-foreach-loop',
        line: offsetToLine(lineStarts, lineStart),
        reason:
          'Skipped complex .forEach() callback (async, return, thisArg, comments, shadowing, or destructuring).',
      })
      continue
    }
    const { idxVar, lenDecl, lenVar } = pickLoopVars(
      receiver,
      parsed.itemName,
      parsed.indexName,
      parsed.bodyCode,
    )
    const innerIndent = `${indent}  `
    let bodyLines: string
    if (parsed.bodyKind === 'expr') {
      bodyLines = `${innerIndent}const ${parsed.itemName} = ${receiver}[${idxVar}]\n${innerIndent}${parsed.body.trim()}`
    } else {
      const trimmedBody = parsed.body.replace(/^\r?\n|\r?\n[ \t]*$/gu, '')
      const content = trimmedBody.trim()
        ? trimmedBody
            .split('\n')
            .map(l => (l.trim() ? `${innerIndent}${l.trimStart()}` : ''))
            .join('\n')
        : ''
      bodyLines = content
        ? `${innerIndent}const ${parsed.itemName} = ${receiver}[${idxVar}]\n${content}`
        : `${innerIndent}const ${parsed.itemName} = ${receiver}[${idxVar}]`
    }
    const replacement = `${indent}for (let ${idxVar} = 0, ${lenDecl} = ${receiver}; ${idxVar} < ${lenVar}; ${idxVar} += 1) {\n${bodyLines}\n${indent}}`
    edits.push({
      start: lineStart,
      end: closeParen + 1 + trailMatch[0].length,
      replacement,
      rule: 'no-foreach-loop',
    })
  }
}

function collectBooleanTernaryEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  const { codeText, source } = lexed
  const re = /\?\s*(true\s*:\s*false|false\s*:\s*true)\b/gu
  for (const match of codeText.matchAll(re)) {
    const qPos = match.index
    const qEnd = qPos + match[0].length
    const isDirect = match[1]!.startsWith('true')
    const exprStart = findTernaryConditionStart(codeText, qPos)
    if (exprStart < 0) {
      continue
    }
    const rawCond = source.slice(exprStart, qPos)
    const rawCondCode = codeText.slice(exprStart, qPos)
    const cond = rawCond.trim()
    const condCode = rawCondCode.trim()
    if (!cond || !condCode || condCode.includes(';')) {
      continue
    }
    const leadingWsLen = rawCond.length - rawCond.trimStart().length
    const replaceStart = exprStart + leadingWsLen
    const replacement = isDirect
      ? isPureTopLevelComparison(condCode)
        ? cond
        : `Boolean(${cond})`
      : SIMPLE_IDENT_RE.test(cond)
        ? `!${cond}`
        : `!(${cond})`
    edits.push({
      start: replaceStart,
      end: qEnd,
      replacement,
      rule: 'no-redundant-boolean-ternary',
    })
  }
}

export function fixSourceInvariantsText(
  relPath: string,
  text: string,
  options: { includePatch?: boolean } = {},
): SourceFixResult {
  let current = text
  const allFixes: AppliedSourceFix[] = []
  let finalSkipped: SkippedSourceFix[] = []

  for (let pass = 0; pass < 3; pass += 1) {
    const lexed = lexSource(current)
    const edits: TextEdit[] = []
    const skipped: SkippedSourceFix[] = []
    collectDateAndGlobalEdits(lexed, edits)
    collectSortReverseEdits(lexed, edits, skipped)
    collectSplitJoinEdits(lexed, edits, skipped)
    collectInstanceofArrayEdits(lexed, edits, skipped)
    collectForEachEdits(lexed, edits, skipped)
    collectBooleanTernaryEdits(lexed, edits)
    collectPass3Edits(lexed, edits)
    const filtered = edits.filter(
      e =>
        e.allowStringStart || !isOffsetInNonCode(lexed.nonCodeSpans, e.start),
    )
    finalSkipped = skipped
    if (filtered.length === 0) {
      break
    }
    const { output, applied } = applyNonOverlappingEdits(
      current,
      lexed.lineStarts,
      filtered,
    )
    if (output === current) {
      break
    }
    current = output
    allFixes.push(...applied)
  }

  const changed = current !== text
  return {
    file: relPath,
    changed,
    output: current,
    fixes: allFixes,
    skipped: finalSkipped,
    ...(options.includePatch && changed
      ? { patch: buildUnifiedPatch(relPath, text, current) }
      : {}),
  }
}
