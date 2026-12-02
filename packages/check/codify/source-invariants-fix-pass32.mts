/**
 * @file Passes 32–36 deterministic `--fix` codemods for safe authored-source
 *   laws: URL/Buffer/Array/TypedArray/Set/Map/Math/BigInt/RegExp.escape
 *   constant folding, and TypeScript `never`/`unknown` utility simplification.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass37To41Edits } from './source-invariants-fix-pass37.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const URL_CANPARSE_EMPTY_RE = /\bURL\.canParse\s*\(\s*['"]['"]\s*\)/gu
const BUFFER_FROM_EMPTY_ARR_RE = /\bBuffer\.from\s*\(\s*\[\s*\]\s*\)/gu
const BUFFER_BYTELENGTH_EMPTY_RE =
  /\bBuffer\.byteLength\s*\(\s*['"]['"]\s*(?:,[^)\n]*)?\)/gu
const BUFFER_ISENCODING_EMPTY_RE = /\bBuffer\.isEncoding\s*\(\s*['"]['"]\s*\)/gu
const ARRAY_OF_EMPTY_RE = /\bArray\.of\s*\(\s*\)/gu
const ARRAY_FROM_EMPTY_STR_RE = /\bArray\.from\s*\(\s*['"]['"]\s*\)/gu
const TYPED_ARRAY_OF_EMPTY_RE = /\b(Uint8|Int32|Float64)Array\.of\s*\(\s*\)/gu
const NEW_SET_SIZE_EMPTY_RE = /\bnew\s+Set\s*\(\s*\)\.size\b/gu
const NEW_MAP_SIZE_EMPTY_RE = /\bnew\s+Map\s*\(\s*\)\.size\b/gu
const MATH_ACOS_ONE_RE = /\bMath\.acos\s*\(\s*1\s*\)/gu
const MATH_ACOSH_ONE_RE = /\bMath\.acosh\s*\(\s*1\s*\)/gu
const MATH_ATAN2_ZERO_ONE_RE = /\bMath\.atan2\s*\(\s*0\s*,\s*1\s*\)/gu
const MATH_LOG_ONE_RE = /\bMath\.log\s*\(\s*1\s*\)/gu
const MATH_ASINH_ZERO_RE = /\bMath\.asinh\s*\(\s*0\s*\)/gu
const MATH_ATANH_ZERO_RE = /\bMath\.atanh\s*\(\s*0\s*\)/gu
const BIGINT_OF_BIGINT_RE = /\bBigInt\s*\(\s*(\d+n)\s*\)/gu
const REGEXP_ESCAPE_EMPTY_RE = /\bRegExp\.escape\s*\(\s*['"]['"]\s*\)/gu
const TS_NEVER_UTIL_RE =
  /\b(Readonly|Uppercase|Lowercase|Capitalize|Uncapitalize|Awaited)<\s*never\s*>/gu
const TS_UNKNOWN_UTIL_RE = /\b(Partial|Required|Readonly)<\s*unknown\s*>/gu

const NEVER_UTIL_RULE_MAP: Readonly<Record<string, TextEdit['rule']>> = {
  Readonly: 'no-ts-readonly-never',
  Uppercase: 'no-ts-uppercase-never',
  Lowercase: 'no-ts-lowercase-never',
  Capitalize: 'no-ts-capitalize-never',
  Uncapitalize: 'no-ts-uncapitalize-never',
  Awaited: 'no-ts-awaited-never',
}

const UNKNOWN_UTIL_RULE_MAP: Readonly<Record<string, TextEdit['rule']>> = {
  Partial: 'no-ts-partial-unknown',
  Required: 'no-ts-required-unknown',
  Readonly: 'no-ts-readonly-unknown',
}

function collectEdit(
  lexed: LexedSource,
  edits: TextEdit[],
  re: RegExp,
  rule: TextEdit['rule'],
  useStrings: boolean,
  buildReplacement: (match: RegExpExecArray) => string,
): void {
  const haystack = useStrings ? lexed.codeWithStrings : lexed.codeText
  re.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(haystack)) !== null) {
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

function collectMappedUtilityEdits(
  lexed: LexedSource,
  edits: TextEdit[],
  re: RegExp,
  ruleMap: Readonly<Record<string, TextEdit['rule']>>,
  replacement: string,
): void {
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const rule = ruleMap[m[1]!]
    if (!rule) {
      continue
    }
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement,
      rule,
    })
  }
}

function collectPass34MathEdits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    MATH_ACOS_ONE_RE,
    'no-math-acos-one-literal',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_ACOSH_ONE_RE,
    'no-math-acosh-one-literal',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_ATAN2_ZERO_ONE_RE,
    'no-math-atan2-zero-one',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_LOG_ONE_RE,
    'no-math-log-one-literal',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_ASINH_ZERO_RE,
    'no-math-asinh-zero-literal',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_ATANH_ZERO_RE,
    'no-math-atanh-zero-literal',
    false,
    () => '0',
  )
}

export function collectPass32To36Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    URL_CANPARSE_EMPTY_RE,
    'no-url-canparse-empty-string',
    true,
    () => 'false',
  )
  collectEdit(
    lexed,
    edits,
    BUFFER_FROM_EMPTY_ARR_RE,
    'no-buffer-from-empty-array',
    false,
    () => 'Buffer.alloc(0)',
  )
  collectEdit(
    lexed,
    edits,
    BUFFER_BYTELENGTH_EMPTY_RE,
    'no-buffer-bytelength-empty-string',
    true,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    BUFFER_ISENCODING_EMPTY_RE,
    'no-buffer-isencoding-empty-string',
    true,
    () => 'false',
  )
  collectEdit(
    lexed,
    edits,
    ARRAY_OF_EMPTY_RE,
    'no-array-of-empty-call',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    ARRAY_FROM_EMPTY_STR_RE,
    'no-array-from-empty-string',
    true,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    TYPED_ARRAY_OF_EMPTY_RE,
    'no-typed-array-of-empty',
    false,
    m => `new ${m[1]!}Array(0)`,
  )
  collectEdit(
    lexed,
    edits,
    NEW_SET_SIZE_EMPTY_RE,
    'no-new-set-size-empty',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    NEW_MAP_SIZE_EMPTY_RE,
    'no-new-map-size-empty',
    false,
    () => '0',
  )
  collectPass34MathEdits(lexed, edits)
  collectEdit(
    lexed,
    edits,
    BIGINT_OF_BIGINT_RE,
    'no-bigint-of-bigint-literal',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    REGEXP_ESCAPE_EMPTY_RE,
    'no-regexp-escape-empty-string',
    true,
    () => "''",
  )
  collectMappedUtilityEdits(
    lexed,
    edits,
    TS_NEVER_UTIL_RE,
    NEVER_UTIL_RULE_MAP,
    'never',
  )
  collectMappedUtilityEdits(
    lexed,
    edits,
    TS_UNKNOWN_UTIL_RE,
    UNKNOWN_UTIL_RULE_MAP,
    'unknown',
  )
  collectPass37To41Edits(lexed, edits)
}
