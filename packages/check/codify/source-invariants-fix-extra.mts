/**
 * @file Pass 3 deterministic `--fix` codemods for safe authored-source laws:
 *   cached `.length` `for`-loops, `for`-loop `++`/`--` → `+= 1`/`-= 1`,
 *   `Object.create(null)` → `{ __proto__: null }`, `void 0` → `undefined`,
 *   `global.` → `globalThis.`, `os.platform()`/`os.arch()` → `process.*`, and
 *   `.trimLeft()`/`.trimRight()` → `.trimStart()`/`.trimEnd()`.
 */

import { findBalancedClose } from './source-invariants-fix-helpers.mts'
import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass9Edits } from './source-invariants-fix-pass9.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const UNCACHED_FOR_RE =
  /\bfor\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+);\s*\1\s*<\s*([A-Za-z_$][\w$.[\]'"]*)\.length\s*;/gu
const FOR_STEP_INCDEC_RE =
  /\bfor\s*\([^;]+;[^;]+;\s*([A-Za-z_$][\w$]*)(\+\+|--)\s*\)/gu
const OBJECT_CREATE_NULL_RE = /\bObject\.create\s*\(\s*null\s*\)/gu
const VOID_ZERO_RE = /\bvoid\s+0\b/gu
const LEGACY_GLOBAL_RE = /(?:^|[^\w.$])(global)\.(?=[A-Za-z_$])/gu
const OS_PLATFORM_ARCH_RE = /\bos\.(platform|arch)\s*\(\s*\)/gu
const TRIM_ALIAS_RE = /\.trim(Left|Right)\s*\(\s*\)/gu
const COMPARE_NAN_RE = /([A-Za-z_$][\w$.[\]]*)\s*([!=]==)\s*NaN\b/gu
const STRING_OCTAL_MODE_RE = /(\bmode\s*:\s*)['"](0?[0-7]{3,4})['"]/gu
const THROW_ERROR_WITHOUT_NEW_RE =
  /\bthrow\s+((?:Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error)\s*\(/gu
const DEBUGGER_STATEMENT_LINE_RE = /^[ \t]*debugger\s*;?[ \t]*\r?\n?/gmu
const UNPREFIXED_NODE_BUILTIN_RE =
  /(\bfrom\s+)(['"])((?:fs|path|os|crypto|child_process|url|util|stream|http|https|net|tls|dns|zlib|events|buffer|timers|worker_threads|perf_hooks|readline|module|v8|vm|tty|inspector|async_hooks)(?:\/[a-z]+)?|assert\/strict)\2/gu
const NON_STRICT_ASSERT_IMPORT_RE = /(\bfrom\s+)(['"])(?:node:)?assert\2/gu
const READFILE_TOSTRING_UTF8_RE =
  /\breadFileSync\s*\(\s*([^,)\n]+?)\s*\)\.toString\s*\(\s*(?:['"]utf-?8['"])?\s*\)/gu
const BUFFER_FROM_BYTE_LENGTH_RE =
  /\bBuffer\.from\s*\(\s*([^,)\n]+?)\s*\)\.(?:length|byteLength)\b/gu
const NEW_DATE_NOW_REDUNDANT_RE =
  /\bnew\s+Date\s*\(\s*Date\.now\s*\(\s*\)\s*\)/gu
const GENERIC_NEW_ARRAY_SINGLE_RE =
  /\bnew\s+Array\s*<([^>\n]+)>\s*\(\s*([^,)\n]+?)\s*\)/gu
const ZLIB_LEGACY_CONSTANT_RE =
  /\bzlib\.(Z_(?:NO_FLUSH|SYNC_FLUSH|FULL_FLUSH|FINISH|OK|BEST_SPEED|BEST_COMPRESSION|DEFAULT_COMPRESSION))\b/gu
const OS_GET_NETWORK_INTERFACES_RE = /\bos\.getNetworkInterfaces\s*\(/gu
const ARRAY_TYPE_NON_SIMPLE_RE =
  /\b((?:Promise|Record|Readonly|Partial|Required|Omit|Pick|Map|Set)<[^>\n]+>)\[\]/gu
const INSTANCEOF_BUFFER_RE = /([A-Za-z_$][\w$.[\]]*)\s+instanceof\s+Buffer\b/gu
const DEPRECATED_UCS2_ENCODING_RE =
  /(\.(?:toString|write|from)\s*\([^)\n]*)(['"])ucs-?2\2/gu

const LENGTH_ALIAS_CANDIDATES = ['length', 'len', 'end', 'count'] as const

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function pickLengthBindingName(initCode: string, bodyCode: string): string {
  for (let i = 0, { length } = LENGTH_ALIAS_CANDIDATES; i < length; i += 1) {
    const candidate = LENGTH_ALIAS_CANDIDATES[i]!
    const re = new RegExp(`(?<![.\\w$])${candidate}(?![\\w$])`, 'u')
    if (!re.test(initCode) && !re.test(bodyCode)) {
      return candidate
    }
  }
  return 'loopLen'
}

function mutatesCollection(expr: string, bodyCode: string): boolean {
  const escaped = escapeRegExp(expr)
  const mutateRe = new RegExp(
    `(?:^|[^\\w$.])${escaped}\\s*(?:\\.\\s*(?:push|pop|shift|unshift|splice)\\s*\\(|\\.\\s*length\\s*=(?!=))`,
    'u',
  )
  return mutateRe.test(bodyCode)
}

function extractForLoopBody(codeText: string, forStart: number): string {
  const openParen = codeText.indexOf('(', forStart)
  if (openParen === -1) {
    return ''
  }
  const closeParen = findBalancedClose(codeText, openParen, '(', ')')
  if (closeParen === -1) {
    return ''
  }
  let pos = closeParen + 1
  const { length } = codeText
  while (pos < length && /\s/u.test(codeText[pos]!)) {
    pos += 1
  }
  if (codeText[pos] === '{') {
    const closeBrace = findBalancedClose(codeText, pos, '{', '}')
    if (closeBrace !== -1) {
      return codeText.slice(pos, closeBrace + 1)
    }
  }
  const semi = codeText.indexOf('\n', pos)
  return semi === -1 ? codeText.slice(pos) : codeText.slice(pos, semi)
}

export function collectUncachedForLengthEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  UNCACHED_FOR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = UNCACHED_FOR_RE.exec(lexed.codeText)) !== null) {
    const start = match.index
    if (isOffsetInNonCode(lexed.nonCodeSpans, start)) {
      continue
    }
    const idxName = match[1]!
    const rawInit = lexed.source.slice(
      start + match[0].indexOf('=') + 1,
      start + match[0].indexOf(';'),
    )
    const initTrimmed = rawInit.trim()
    const exprStartOffset = match[0].lastIndexOf('<') + 1
    const rawExpr = lexed.source
      .slice(start + exprStartOffset, start + match[0].lastIndexOf('.length'))
      .trim()
    if (!rawExpr || rawExpr.includes('(')) {
      continue
    }
    const bodyCode = extractForLoopBody(lexed.codeText, start)
    if (mutatesCollection(rawExpr, bodyCode)) {
      continue
    }
    const lenVar = pickLengthBindingName(match[2]!, bodyCode)
    const destructure =
      lenVar === 'length'
        ? `{ length } = ${rawExpr}`
        : `{ length: ${lenVar} } = ${rawExpr}`
    edits.push({
      start,
      end: start + match[0].length,
      replacement: `for (let ${idxName} = ${initTrimmed}, ${destructure}; ${idxName} < ${lenVar};`,
      rule: 'no-uncached-for-length',
    })
  }
}

export function collectIncrementDecrementEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  FOR_STEP_INCDEC_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FOR_STEP_INCDEC_RE.exec(lexed.codeText)) !== null) {
    const varName = match[1]!
    const op = match[2]!
    const opIdx = match.index + match[0].lastIndexOf(op)
    if (isOffsetInNonCode(lexed.nonCodeSpans, opIdx)) {
      continue
    }
    const stepStart = opIdx - varName.length
    edits.push({
      start: stepStart,
      end: opIdx + 2,
      replacement: `${varName} ${op === '++' ? '+= 1' : '-= 1'}`,
      rule: 'no-increment-decrement-operator',
    })
  }
}

function collectPatternReplace(
  lexed: LexedSource,
  edits: TextEdit[],
  re: RegExp,
  rule: TextEdit['rule'],
  buildReplacement: (match: RegExpExecArray) => {
    startOffset: number
    length: number
    replacement: string
  },
): void {
  re.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(lexed.codeText)) !== null) {
    const spec = buildReplacement(match)
    const start = match.index + spec.startOffset
    if (isOffsetInNonCode(lexed.nonCodeSpans, start)) {
      continue
    }
    edits.push({
      start,
      end: start + spec.length,
      replacement: spec.replacement,
      rule,
    })
  }
}

export function collectCompareNanEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  COMPARE_NAN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = COMPARE_NAN_RE.exec(lexed.codeText)) !== null) {
    const start = match.index
    if (isOffsetInNonCode(lexed.nonCodeSpans, start)) {
      continue
    }
    let prev = start - 1
    while (prev >= 0 && /\s/u.test(lexed.codeText[prev]!)) {
      prev -= 1
    }
    const prevCh = prev >= 0 ? lexed.codeText[prev]! : ''
    if (
      prevCh === '.' ||
      prevCh === '+' ||
      prevCh === '-' ||
      prevCh === '*' ||
      prevCh === '/' ||
      prevCh === '%' ||
      prevCh === ')' ||
      prevCh === ']'
    ) {
      continue
    }
    const expr = lexed.source.slice(start, start + match[1]!.length).trim()
    const op = match[2]!
    const replacement =
      op === '===' ? `Number.isNaN(${expr})` : `!Number.isNaN(${expr})`
    edits.push({
      start,
      end: start + match[0].length,
      replacement,
      rule: 'no-compare-nan',
    })
  }
}

export function collectStringOctalModeEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  STRING_OCTAL_MODE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = STRING_OCTAL_MODE_RE.exec(lexed.codeWithStrings)) !== null) {
    const start = match.index
    if (isOffsetInNonCode(lexed.nonCodeSpans, start)) {
      continue
    }
    const prefix = lexed.source.slice(start, start + match[1]!.length)
    const rawDigits = match[2]!
    const normalizedDigits =
      rawDigits.length === 4 && rawDigits.startsWith('0')
        ? rawDigits.slice(1)
        : rawDigits
    edits.push({
      start,
      end: start + match[0].length,
      replacement: `${prefix}0o${normalizedDigits}`,
      rule: 'no-string-octal-fs-mode',
    })
  }
}

function collectCodeWithStringsReplace(
  lexed: LexedSource,
  edits: TextEdit[],
  re: RegExp,
  rule: TextEdit['rule'],
  buildReplacement: (match: RegExpExecArray) => string,
): void {
  re.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(lexed.codeWithStrings)) !== null) {
    const start = match.index
    if (isOffsetInNonCode(lexed.nonCodeSpans, start)) {
      continue
    }
    edits.push({
      start,
      end: start + match[0].length,
      replacement: buildReplacement(match),
      rule,
    })
  }
}

export function collectPass3Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectUncachedForLengthEdits(lexed, edits)
  collectIncrementDecrementEdits(lexed, edits)
  collectCompareNanEdits(lexed, edits)
  collectStringOctalModeEdits(lexed, edits)
  collectPatternReplace(
    lexed,
    edits,
    THROW_ERROR_WITHOUT_NEW_RE,
    'no-throw-error-without-new',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: `throw new ${m[1]!}(`,
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    DEBUGGER_STATEMENT_LINE_RE,
    'no-debugger-statement',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: '',
    }),
  )
  collectCodeWithStringsReplace(
    lexed,
    edits,
    UNPREFIXED_NODE_BUILTIN_RE,
    'no-unprefixed-node-builtin',
    m => `${m[1]!}${m[2]!}node:${m[3]!}${m[2]!}`,
  )
  collectCodeWithStringsReplace(
    lexed,
    edits,
    NON_STRICT_ASSERT_IMPORT_RE,
    'no-non-strict-assert-import',
    m => `${m[1]!}${m[2]!}node:assert/strict${m[2]!}`,
  )
  collectCodeWithStringsReplace(
    lexed,
    edits,
    READFILE_TOSTRING_UTF8_RE,
    'no-fs-readfile-tostring-utf8',
    m => `readFileSync(${m[1]!}, 'utf8')`,
  )
  collectCodeWithStringsReplace(
    lexed,
    edits,
    BUFFER_FROM_BYTE_LENGTH_RE,
    'no-buffer-from-byte-length',
    m => `Buffer.byteLength(${m[1]!})`,
  )
  collectPatternReplace(
    lexed,
    edits,
    NEW_DATE_NOW_REDUNDANT_RE,
    'no-new-date-now-redundant',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: 'new Date()',
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    GENERIC_NEW_ARRAY_SINGLE_RE,
    'no-generic-new-array',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: `Array.from<${m[1]!.trim()}>({ length: ${m[2]!} })`,
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    ZLIB_LEGACY_CONSTANT_RE,
    'no-deprecated-zlib-constants',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: `zlib.constants.${m[1]!}`,
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    OS_GET_NETWORK_INTERFACES_RE,
    'no-deprecated-os-network-interfaces',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: 'os.networkInterfaces(',
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    ARRAY_TYPE_NON_SIMPLE_RE,
    'no-array-type-non-simple-brackets',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: `Array<${m[1]!}>`,
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    INSTANCEOF_BUFFER_RE,
    'no-instanceof-buffer',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: `Buffer.isBuffer(${m[1]!})`,
    }),
  )
  collectCodeWithStringsReplace(
    lexed,
    edits,
    DEPRECATED_UCS2_ENCODING_RE,
    'no-deprecated-ucs2-encoding',
    m => `${m[1]!}${m[2]!}utf16le${m[2]!}`,
  )
  collectPass9Edits(lexed, edits)
  collectPatternReplace(
    lexed,
    edits,
    OBJECT_CREATE_NULL_RE,
    'no-slow-null-prototype',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: '{ __proto__: null }',
    }),
  )
  collectPatternReplace(lexed, edits, VOID_ZERO_RE, 'no-void-zero', m => ({
    startOffset: 0,
    length: m[0].length,
    replacement: 'undefined',
  }))
  collectPatternReplace(
    lexed,
    edits,
    LEGACY_GLOBAL_RE,
    'no-legacy-global-identifier',
    m => ({
      startOffset: m[0].indexOf('global'),
      length: 'global'.length,
      replacement: 'globalThis',
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    OS_PLATFORM_ARCH_RE,
    'no-os-platform-arch-call',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: `process.${m[1]!}`,
    }),
  )
  collectPatternReplace(
    lexed,
    edits,
    TRIM_ALIAS_RE,
    'no-deprecated-string-trim-aliases',
    m => ({
      startOffset: 0,
      length: m[0].length,
      replacement: m[1] === 'Left' ? '.trimStart()' : '.trimEnd()',
    }),
  )
}
