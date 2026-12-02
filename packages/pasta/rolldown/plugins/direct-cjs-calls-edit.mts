// Indirect `(0, obj.prop)(...)` call matching, comment/paren-safe span edits,
// and V3 VLQ sourcemap emission for the direct-cjs-calls Rolldown plugin.

import { staticPropertyName } from './direct-cjs-calls-ast.mts'

const VLQ_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const IDENT_CHAR_RE = /[A-Za-z0-9_$]/
const LINE_TERM_RE = /[\r\n\u2028\u2029]/

export function matchIndirectMemberCall(node) {
  const callee =
    node.type === 'CallExpression'
      ? node.callee
      : node.type === 'TaggedTemplateExpression'
        ? node.tag
        : null
  if (
    !callee ||
    callee.type !== 'SequenceExpression' ||
    callee.expressions.length !== 2
  ) {
    return null
  }
  const [first, second] = callee.expressions
  if (
    first.type !== 'Literal' ||
    typeof first.value !== 'number' ||
    first.value !== 0 ||
    second.type !== 'MemberExpression' ||
    second.optional ||
    second.object.type !== 'Identifier'
  ) {
    return null
  }
  return {
    callee,
    first,
    second,
    objectName: second.object.name,
    propertyName: staticPropertyName(second),
  }
}

function findAfterComma(code, from, limit) {
  let i = from
  while (i < limit) {
    const ch = code[i]
    if (ch === ',') {
      i += 1
      while (i < limit && /\s/.test(code[i])) {
        i += 1
      }
      return i
    }
    if (ch === '/' && code[i + 1] === '*') {
      i = code.indexOf('*/', i + 2) + 2
    } else if (ch === '/' && code[i + 1] === '/') {
      i += 2
      while (i < limit && !LINE_TERM_RE.test(code[i])) {
        i += 1
      }
      i += 1
    } else {
      i += 1
    }
  }
}

function findEnclosingParens(code, seqStart, seqEnd, minStart, maxEnd) {
  let left = seqStart
  let right = seqEnd
  let found = false
  for (;;) {
    let l = left - 1
    while (l >= minStart && /\s/.test(code[l])) {
      l -= 1
    }
    let r = right
    while (r < maxEnd && /\s/.test(code[r])) {
      r += 1
    }
    if (l >= minStart && r < maxEnd && code[l] === '(' && code[r] === ')') {
      left = l
      right = r + 1
      found = true
    } else {
      break
    }
  }
  return found ? { open: left, close: right } : null
}

export function pushCallEdits(code, node, matched, edits) {
  const afterComma = findAfterComma(
    code,
    matched.first.end,
    matched.second.start,
  )
  const hasLineTermBeforeSecond = LINE_TERM_RE.test(
    code.slice(afterComma, matched.second.start),
  )
  const parens = hasLineTermBeforeSecond
    ? null
    : findEnclosingParens(
        code,
        matched.callee.start,
        matched.callee.end,
        node.start,
        node.end,
      )
  if (parens) {
    const needsSpace =
      parens.open > 0 && IDENT_CHAR_RE.test(code[parens.open - 1])
    edits.push({
      start: parens.open,
      end: afterComma,
      replacement: needsSpace ? ' ' : '',
    })
    edits.push({
      start: matched.callee.end,
      end: parens.close,
      replacement: '',
    })
  } else {
    edits.push({
      start: matched.callee.start,
      end: afterComma,
      replacement: '',
    })
  }
}

function encodeVlq(value) {
  let vlq = value < 0 ? (-value << 1) + 1 : value << 1
  let out = ''
  do {
    let digit = vlq & 31
    vlq >>>= 5
    if (vlq > 0) {
      digit |= 32
    }
    out += VLQ_CHARS[digit]
  } while (vlq > 0)
  return out
}

export function applyEdits(code, edits, needMap) {
  edits.sort((a, b) => a.start - b.start)
  let out = ''
  let pos = 0
  if (!needMap) {
    for (const edit of edits) {
      out += code.slice(pos, edit.start) + edit.replacement
      pos = edit.end
    }
    return { code: out + code.slice(pos), map: null }
  }
  const lines = []
  let segments = []
  let inLine = 0
  let inCol = 0
  let outCol = 0
  let prevOutCol = 0
  let prevInLine = 0
  let prevInCol = 0
  const addSegment = () => {
    segments.push(
      encodeVlq(outCol - prevOutCol) +
        'A' +
        encodeVlq(inLine - prevInLine) +
        encodeVlq(inCol - prevInCol),
    )
    prevOutCol = outCol
    prevInLine = inLine
    prevInCol = inCol
  }
  const copyUnchanged = (from, to) => {
    let cursor = from
    while (cursor < to) {
      const nl = code.indexOf('\n', cursor)
      if (nl === -1 || nl >= to) {
        addSegment()
        const len = to - cursor
        out += code.slice(cursor, to)
        inCol += len
        outCol += len
        return
      }
      if (nl > cursor) {
        addSegment()
      }
      out += code.slice(cursor, nl + 1)
      inLine += 1
      inCol = 0
      lines.push(segments.join(','))
      segments = []
      outCol = 0
      prevOutCol = 0
      cursor = nl + 1
    }
  }
  const advanceInput = (from, to) => {
    let cursor = from
    while (cursor < to) {
      const nl = code.indexOf('\n', cursor)
      if (nl === -1 || nl >= to) {
        inCol += to - cursor
        return
      }
      inLine += 1
      inCol = 0
      cursor = nl + 1
    }
  }
  for (const edit of edits) {
    copyUnchanged(pos, edit.start)
    if (edit.replacement) {
      addSegment()
      out += edit.replacement
      outCol += edit.replacement.length
    }
    advanceInput(edit.start, edit.end)
    pos = edit.end
  }
  copyUnchanged(pos, code.length)
  lines.push(segments.join(','))
  return {
    code: out,
    map: { version: 3, sources: [''], names: [], mappings: lines.join(';') },
  }
}
