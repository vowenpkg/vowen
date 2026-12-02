/**
 * @file Rolldown hook `filter` regex hygiene checks (rolldown/rolldown#12240)
 *   and shared brace/line scanning utilities used by `check-rolldown-config`.
 */

export interface RolldownFilterRegexViolation {
  file: string
  line: number
  rule: 'rolldown-filter-unicode-shorthand' | 'rolldown-filter-regress-fallback'
  message: string
}

export const ROLLDOWN_FILTER_REGEX_ISSUE_URL =
  'https://github.com/rolldown/rolldown/issues/12240'
export const ROLLDOWN_FILTER_REGEX_FIX_PR_URL =
  'https://github.com/rolldown/rolldown/pull/12247'
export const ROLLDOWN_FILTER_REGEX_FIXED_VERSION = '1.5.1'
export const ROLLDOWN_FILTER_REGEX_TAG = 'v1.5.1'
export const ROLLDOWN_FILTER_REGEX_SOURCE_URL = `https://github.com/rolldown/rolldown/blob/${ROLLDOWN_FILTER_REGEX_TAG}/crates/rolldown_utils/src/js_regex.rs#L101-L166`

// Matches `filter: {` hook filter object openers.
const FILTER_BLOCK_START_RE = /\bfilter\s*:\s*\{/gu
// Matches `code:` or `id:` properties inside a Rolldown `filter` object.
const FILTER_FIELD_RE = /\b(code|id)\s*:/gu
// Matches JS regex literals `/pattern/flags` or `new RegExp('pattern', 'flags')`.
const REGEX_LITERAL_OR_CTOR_RE =
  /\/((?:\\.|\[(?:\\.|[^\]])*\]|[^/\\\n])+)\/([dgimsuvy]*)|\b(?:new\s+)?RegExp\s*\(\s*(['"])((?:\\.|[^\\])*?)\3(?:\s*,\s*(['"])([dgimsuvy]*)\5)?/gu

function matchBackreference(pattern: string, i: number): string | undefined {
  const next = pattern[i + 1]
  if (next === undefined) {
    return undefined
  }
  if (next >= '1' && next <= '9') {
    return `\\${next}`
  }
  if (next === 'k' && pattern[i + 2] === '<') {
    return '\\k<...>'
  }
  return undefined
}

function matchLookaround(pattern: string, i: number): string | undefined {
  if (pattern[i + 1] !== '?') {
    return undefined
  }
  const third = pattern[i + 2]
  if (third === '=' || third === '!') {
    return `(?${third}...)`
  }
  const fourth = pattern[i + 3]
  if (third === '<' && (fourth === '=' || fourth === '!')) {
    return `(?<${fourth}...)`
  }
  return undefined
}

export function findRegressFallbackFeature(
  pattern: string,
): string | undefined {
  let inCharClass = false
  for (let i = 0, { length } = pattern; i < length; i += 1) {
    const ch = pattern[i]!
    if (ch === '\\') {
      if (!inCharClass) {
        const backref = matchBackreference(pattern, i)
        if (backref) {
          return backref
        }
      }
      i += 1
      continue
    }
    if (ch === '[') {
      inCharClass = true
      continue
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false
      continue
    }
    if (!inCharClass && ch === '(') {
      const lookaround = matchLookaround(pattern, i)
      if (lookaround) {
        return lookaround
      }
    }
  }
  return undefined
}

export function findRegressFallbackFlag(flags: string): string | undefined {
  if (flags.includes('y')) {
    return '/.../y'
  }
  if (flags.includes('v')) {
    return '/.../v'
  }
  return undefined
}

export function isRolldownAtLeast(
  version: string | undefined,
  minMajor: number,
  minMinor: number,
  minPatch: number,
): boolean {
  if (!version) {
    return false
  }
  const match = /(\d+)\.(\d+)\.(\d+)/u.exec(version)
  if (!match) {
    return false
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (major !== minMajor) {
    return major > minMajor
  }
  if (minor !== minMinor) {
    return minor > minMinor
  }
  return patch >= minPatch
}

export function findUnicodeShorthand(pattern: string): string | undefined {
  let inCharClass = false
  for (let i = 0, { length } = pattern; i < length; i += 1) {
    const ch = pattern[i]!
    if (ch === '\\') {
      const next = pattern[i + 1]
      if (
        next === 'w' ||
        next === 'W' ||
        next === 'd' ||
        next === 'D' ||
        (!inCharClass && (next === 'b' || next === 'B'))
      ) {
        return `\\${next}`
      }
      i += 1
      continue
    }
    if (ch === '[') {
      inCharClass = true
      continue
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false
    }
  }
  return undefined
}

function skipQuotedString(text: string, start: number): number {
  const quote = text[start]!
  for (let i = start + 1, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === quote) {
      return i
    }
  }
  return text.length - 1
}

function skipRegexLiteral(text: string, start: number): number {
  let inCharClass = false
  for (let i = start + 1, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '[') {
      inCharClass = true
      continue
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false
      continue
    }
    if ((ch === '/' && !inCharClass) || ch === '\n') {
      return i
    }
  }
  return text.length - 1
}

function skipSlashToken(text: string, start: number): number {
  const next = text[start + 1]
  if (next === '/') {
    const nl = text.indexOf('\n', start + 2)
    return nl === -1 ? text.length - 1 : nl
  }
  if (next === '*') {
    const end = text.indexOf('*/', start + 2)
    return end === -1 ? text.length - 1 : end + 1
  }
  return skipRegexLiteral(text, start)
}

export function findMatchingBrace(text: string, openIndex: number): number {
  let depth = 0
  for (let i = openIndex, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuotedString(text, i)
      continue
    }
    if (ch === '/') {
      i = skipSlashToken(text, i)
      continue
    }
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

export function lineNumberAt(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset; i += 1) {
    if (text[i] === '\n') {
      line += 1
    }
  }
  return line
}

function extractFilterFieldSlice(
  block: string,
  fieldValueStart: number,
): string {
  let depth = 0
  for (let i = fieldValueStart, { length } = block; i < length; i += 1) {
    const ch = block[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuotedString(block, i)
      continue
    }
    if (ch === '/') {
      i = skipSlashToken(block, i)
      continue
    }
    if (ch === '{' || ch === '[' || ch === '(') {
      depth += 1
    } else if (ch === '}' || ch === ']' || ch === ')') {
      if (depth === 0) {
        return block.slice(fieldValueStart, i)
      }
      depth -= 1
    } else if (ch === ',' && depth === 0) {
      return block.slice(fieldValueStart, i)
    }
  }
  return block.slice(fieldValueStart)
}

function unescapeJsString(raw: string): string {
  return raw.replaceAll('\\\\', '\\')
}

function checkFilterBlockRegexes(
  relFile: string,
  fullText: string,
  blockStart: number,
  blockEnd: number,
  violations: RolldownFilterRegexViolation[],
  rolldownVersion?: string,
): void {
  const asciiFixed = isRolldownAtLeast(rolldownVersion, 1, 5, 1)
  const block = fullText.slice(blockStart, blockEnd)
  FILTER_FIELD_RE.lastIndex = 0
  let fieldMatch = FILTER_FIELD_RE.exec(block)
  while (fieldMatch !== null) {
    const field = fieldMatch[1] as 'code' | 'id'
    const valueStart = fieldMatch.index + fieldMatch[0].length
    const valueSlice = extractFilterFieldSlice(block, valueStart)
    REGEX_LITERAL_OR_CTOR_RE.lastIndex = 0
    let rxMatch = REGEX_LITERAL_OR_CTOR_RE.exec(valueSlice)
    while (rxMatch !== null) {
      const pattern =
        rxMatch[1] !== undefined ? rxMatch[1] : unescapeJsString(rxMatch[4]!)
      const flags = rxMatch[1] !== undefined ? (rxMatch[2] ?? '') : (rxMatch[6] ?? '')
      const absOffset = blockStart + valueStart + rxMatch.index
      const line = lineNumberAt(fullText, absOffset)
      const regressFeature =
        findRegressFallbackFlag(flags) ?? findRegressFallbackFeature(pattern)
      if (regressFeature) {
        violations.push({
          file: relFile,
          line,
          rule: 'rolldown-filter-regress-fallback',
          message: `Avoid \`${regressFeature}\` in Rolldown \`filter.${field}\` regex (forces backtracking \`regress\` fallback as of rolldown@${ROLLDOWN_FILTER_REGEX_TAG}; see ${ROLLDOWN_FILTER_REGEX_ISSUE_URL}, ${ROLLDOWN_FILTER_REGEX_FIX_PR_URL}, and ${ROLLDOWN_FILTER_REGEX_SOURCE_URL}).`,
        })
      } else if (field === 'code' && !asciiFixed) {
        const shorthand = findUnicodeShorthand(pattern)
        if (shorthand) {
          violations.push({
            file: relFile,
            line,
            rule: 'rolldown-filter-unicode-shorthand',
            message: `Avoid \`${shorthand}\` in Rolldown \`filter.code\` regex (compiled Unicode-aware in Rust before rolldown@${ROLLDOWN_FILTER_REGEX_FIXED_VERSION}; see ${ROLLDOWN_FILTER_REGEX_ISSUE_URL}, fixed in ${ROLLDOWN_FILTER_REGEX_FIX_PR_URL}); use plain strings or ASCII classes.`,
          })
        }
      }
      rxMatch = REGEX_LITERAL_OR_CTOR_RE.exec(valueSlice)
    }
    fieldMatch = FILTER_FIELD_RE.exec(block)
  }
}

export function checkRolldownFilterRegexText(
  relFile: string,
  text: string,
  options: { rolldownVersion?: string } = {},
): RolldownFilterRegexViolation[] {
  if (!text.includes('filter')) {
    return []
  }
  const violations: RolldownFilterRegexViolation[] = []
  FILTER_BLOCK_START_RE.lastIndex = 0
  let match = FILTER_BLOCK_START_RE.exec(text)
  while (match !== null) {
    const openBrace = match.index + match[0].length - 1
    const closeBrace = findMatchingBrace(text, openBrace)
    if (closeBrace !== -1) {
      checkFilterBlockRegexes(
        relFile,
        text,
        openBrace,
        closeBrace,
        violations,
        options.rolldownVersion,
      )
      FILTER_BLOCK_START_RE.lastIndex = closeBrace + 1
    }
    match = FILTER_BLOCK_START_RE.exec(text)
  }
  return violations
}
