/**
 * @file Passes 42–46 deterministic `--fix` codemods for safe authored-source
 *   laws: `URL.parse('')`, `crc32('')`, empty `atob`/`btoa`/URI codings,
 *   extended TypedArray/Math/Array/Number/Object folding, TypeScript utility
 *   simplifications, and non-finite `JSON.stringify` constants.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass47To51Edits } from './source-invariants-fix-pass47.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const URL_PARSE_EMPTY_RE = /\bURL\.parse\s*\(\s*['"]['"]\s*\)/gu
const CRC32_EMPTY_RE = /\bcrc32\s*\(\s*['"]['"]\s*\)/gu
const ATOB_BTOA_EMPTY_RE = /\b(?:atob|btoa)\s*\(\s*['"]['"]\s*\)/gu
const URI_EMPTY_RE =
  /\b(?:encode|decode)URI(?:Component)?\s*\(\s*['"]['"]\s*\)/gu
const EXTRA_TA_OF_EMPTY_RE =
  /\b(Float32|Int8|Int16|Uint16|Uint32|BigInt64|BigUint64)Array\.of\s*\(\s*\)/gu
const EXTRA_TA_FROM_EMPTY_RE =
  /\b(Float32|Int8|Int16|Uint16|Uint32|BigInt64|BigUint64)Array\.from\s*\(\s*\[\s*\]\s*\)/gu
const MATH_HYPOT_EMPTY_RE = /\bMath\.hypot\s*\(\s*\)/gu
const ARR_TOSPLICED_EMPTY_RE = /\[\s*\]\.toSpliced\s*\(\s*\)/gu
const MATH_FROUND_ZERO_ONE_RE = /\bMath\.fround\s*\(\s*(0|1)\s*\)/gu
const MATH_ABS_ZERO_RE = /\bMath\.abs\s*\(\s*-?0\s*\)/gu
const MATH_ABS_NEG_LIT_RE = /\bMath\.abs\s*\(\s*-([1-9]\d*(?:\.\d+)?)\s*\)/gu
const ARR_TOSTRING_EMPTY_RE = /\[\s*\]\.toString\s*\(\s*\)/gu
const ARR_TOLOCALESTRING_EMPTY_RE = /\[\s*\]\.toLocaleString\s*\(\s*\)/gu
const NUM_ISFINITE_NUM_NAN_RE = /\bNumber\.isFinite\s*\(\s*Number\.NaN\s*\)/gu
const NUM_ISNAN_NUM_NAN_RE = /\bNumber\.isNaN\s*\(\s*Number\.NaN\s*\)/gu
const OBJ_KEYS_NULL_PROTO_RE =
  /\bObject\.(?:keys|values|entries)\s*\(\s*\{\s*__proto__\s*:\s*null\s*\}\s*\)/gu
const TS_AWAITED_PROMISE_NEVER_RE = /\bAwaited<\s*Promise<\s*never\s*>\s*>/gu
const TS_NONNULLABLE_NULL_UNDEF_RE =
  /\bNonNullable<\s*(?:null\s*\|\s*undefined|undefined\s*\|\s*null)\s*>/gu
const TS_EXCLUDE_DISJOINT_RE =
  /\bExclude<\s*(string\s*,\s*(?:number|boolean)|number\s*,\s*(?:string|boolean)|boolean\s*,\s*(?:string|number))\s*>/gu
const TS_EXTRACT_DISJOINT_RE =
  /\bExtract<\s*(?:string\s*,\s*(?:number|boolean)|number\s*,\s*(?:string|boolean)|boolean\s*,\s*(?:string|number))\s*>/gu
const TS_KEYOF_UNIT_RE = /\bkeyof\s+(?:null|undefined|void)\b/gu
const TS_AWAITED_PROMISE_PRIM_RE =
  /\bAwaited<\s*Promise<\s*(string|number|boolean|null|undefined|void|symbol|bigint)\s*>\s*>/gu
const TS_EMPTY_OBJ_UTIL_RE = /\b(Partial|Required|Readonly)<\s*\{\s*\}\s*>/gu
const JSON_STR_NONFINITE_RE =
  /\bJSON\.stringify\s*\(\s*(?:NaN|-?Infinity)\s*\)/gu

const EMPTY_OBJ_UTIL_RULE_MAP: Readonly<Record<string, TextEdit['rule']>> = {
  Partial: 'no-ts-partial-empty-object',
  Required: 'no-ts-required-empty-object',
  Readonly: 'no-ts-readonly-empty-object',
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

function collectPass44Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    EXTRA_TA_OF_EMPTY_RE,
    'no-extra-typed-array-of-empty',
    false,
    m => `new ${m[1]!}Array(0)`,
  )
  collectEdit(
    lexed,
    edits,
    EXTRA_TA_FROM_EMPTY_RE,
    'no-extra-typed-array-from-empty',
    false,
    m => `new ${m[1]!}Array(0)`,
  )
  collectEdit(
    lexed,
    edits,
    MATH_HYPOT_EMPTY_RE,
    'no-math-hypot-empty-call',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    ARR_TOSPLICED_EMPTY_RE,
    'no-array-tospliced-empty-call',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    MATH_FROUND_ZERO_ONE_RE,
    'no-math-fround-zero-or-one',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    MATH_ABS_ZERO_RE,
    'no-math-abs-zero-literal',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_ABS_NEG_LIT_RE,
    'no-math-abs-negative-literal',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    ARR_TOSTRING_EMPTY_RE,
    'no-array-tostring-empty-literal',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    ARR_TOLOCALESTRING_EMPTY_RE,
    'no-array-tolocalestring-empty-literal',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    NUM_ISFINITE_NUM_NAN_RE,
    'no-number-isfinite-number-nan',
    false,
    () => 'false',
  )
  collectEdit(
    lexed,
    edits,
    NUM_ISNAN_NUM_NAN_RE,
    'no-number-isnan-number-nan',
    false,
    () => 'true',
  )
  collectEdit(
    lexed,
    edits,
    OBJ_KEYS_NULL_PROTO_RE,
    'no-object-keys-null-proto-empty',
    false,
    () => '[]',
  )
}

function collectPass45And46Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    TS_AWAITED_PROMISE_NEVER_RE,
    'no-ts-awaited-promise-never',
    false,
    () => 'never',
  )
  collectEdit(
    lexed,
    edits,
    TS_NONNULLABLE_NULL_UNDEF_RE,
    'no-ts-nonnullable-null-undefined-union',
    false,
    () => 'never',
  )
  collectEdit(
    lexed,
    edits,
    TS_EXCLUDE_DISJOINT_RE,
    'no-ts-exclude-disjoint-primitives',
    false,
    m => m[1]!.split(',')[0]!.trim(),
  )
  collectEdit(
    lexed,
    edits,
    TS_EXTRACT_DISJOINT_RE,
    'no-ts-extract-disjoint-primitives',
    false,
    () => 'never',
  )
  collectEdit(
    lexed,
    edits,
    TS_KEYOF_UNIT_RE,
    'no-ts-keyof-unit-primitive',
    false,
    () => 'never',
  )
  collectEdit(
    lexed,
    edits,
    TS_AWAITED_PROMISE_PRIM_RE,
    'no-ts-awaited-promise-primitive',
    false,
    m => m[1]!,
  )
  TS_EMPTY_OBJ_UTIL_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TS_EMPTY_OBJ_UTIL_RE.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const rule = EMPTY_OBJ_UTIL_RULE_MAP[m[1]!]
    if (!rule) {
      continue
    }
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: '{}',
      rule,
    })
  }
  collectEdit(
    lexed,
    edits,
    JSON_STR_NONFINITE_RE,
    'no-json-stringify-nonfinite-literal',
    false,
    () => "'null'",
  )
}

export function collectPass42To46Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    URL_PARSE_EMPTY_RE,
    'no-url-parse-static-empty',
    true,
    () => 'null',
  )
  collectEdit(
    lexed,
    edits,
    CRC32_EMPTY_RE,
    'no-zlib-crc32-empty-string',
    true,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    ATOB_BTOA_EMPTY_RE,
    'no-atob-btoa-empty-string',
    true,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    URI_EMPTY_RE,
    'no-encode-decode-uri-empty-string',
    true,
    () => "''",
  )
  collectPass44Edits(lexed, edits)
  collectPass45And46Edits(lexed, edits)
  collectPass47To51Edits(lexed, edits)
}
