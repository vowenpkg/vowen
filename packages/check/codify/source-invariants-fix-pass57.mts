/**
 * @file Passes 57–61 deterministic `--fix` codemods for safe authored-source
 *   laws: empty `Buffer` comparisons/concat, empty `URLSearchParams`/`Headers`/
 *   `Uint8Array(0)`/`Set`/`Map` folds, empty-string `localeCompare`/
 *   `isWellFormed`/`toWellFormed`, `Number.isInteger(Number.*_INFINITY)`, and
 *   TypeScript primitive & empty-tuple utility simplifications.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const BUF_EMPTY_EQUALS_RE =
  /\bBuffer\.alloc\s*\(\s*0\s*\)\.equals\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/gu
const BUF_EMPTY_COMPARE_RE =
  /\bBuffer\.compare\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*,\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/gu
const BUF_CONCAT_SINGLE_EMPTY_RE =
  /\bBuffer\.concat\s*\(\s*\[\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\]\s*\)/gu
const ARR_FROM_EMPTY_USP_RE =
  /\bArray\.from\s*\(\s*new\s+URLSearchParams\s*\(\s*\)\s*\)/gu
const ARR_FROM_EMPTY_HEADERS_RE =
  /\bArray\.from\s*\(\s*new\s+Headers\s*\(\s*\)\s*\)/gu
const U8_EMPTY_SLICE_RE = /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.slice\s*\(\s*\)/gu
const U8_EMPTY_JOIN_RE = /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.join\s*\(\s*\)/gu
const U8_EMPTY_TOSTR_RE =
  /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.toString\s*\(\s*\)/gu
const U8_EMPTY_LEN_RE = /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.length\b/gu
const U8_EMPTY_OFFSET_RE = /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.byteOffset\b/gu
const U8_EMPTY_REORDER_RE =
  /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.(?:toReversed|toSorted)\s*\(\s*\)/gu
const STR_EMPTY_LOCALE_CMP_RE = /['"]['"]\.localeCompare\s*\(\s*['"]['"]\s*\)/gu
const STR_EMPTY_ISWELL_RE = /['"]['"]\.isWellFormed\s*\(\s*\)/gu
const STR_EMPTY_TOWELL_RE = /['"]['"]\.toWellFormed\s*\(\s*\)/gu
const MAP_FROM_EMPTY_SET_RE = /\bnew\s+Map\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/gu
const ARR_FROM_EMPTY_U8_RE =
  /\bArray\.from\s*\(\s*new\s+Uint8Array\s*\(\s*0\s*\)\s*\)/gu
const SET_FROM_EMPTY_MAP_RE = /\bnew\s+Set\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/gu
const SET_FROM_EMPTY_U8_RE =
  /\bnew\s+Set\s*\(\s*new\s+Uint8Array\s*\(\s*0\s*\)\s*\)/gu
const NUM_ISINT_INF_RE =
  /\bNumber\.(?:isInteger|isSafeInteger)\s*\(\s*Number\.(?:POSITIVE|NEGATIVE)_INFINITY\s*\)/gu
const TS_THIS_PARAM_PRIM_RE =
  /\bThisParameterType<\s*(?:string|number|boolean|symbol|bigint)\s*>/gu
const TS_OMIT_THIS_PARAM_PRIM_RE =
  /\bOmitThisParameter<\s*(string|number|boolean|symbol|bigint)\s*>/gu
const TS_EXCLUDE_BIGINT_SYM_RE =
  /\bExclude<\s*(bigint\s*,\s*(?:string|number|boolean|symbol)|symbol\s*,\s*(?:string|number|boolean|bigint))\s*>/gu
const TS_EXTRACT_BIGINT_SYM_RE =
  /\bExtract<\s*(?:bigint\s*,\s*(?:string|number|boolean|symbol)|symbol\s*,\s*(?:string|number|boolean|bigint))\s*>/gu
const TS_EMPTY_TUPLE_ID_RE =
  /\b(NonNullable|Awaited|Required|Partial|NoInfer)<\s*\[\s*\]\s*>/gu
const TS_READONLY_EMPTY_TUPLE_RE = /\bReadonly<\s*\[\s*\]\s*>/gu

const EMPTY_TUPLE_ID_MAP: Readonly<Record<string, TextEdit['rule']>> = {
  NonNullable: 'no-ts-nonnullable-empty-tuple',
  Awaited: 'no-ts-awaited-empty-tuple',
  Required: 'no-ts-required-empty-tuple',
  Partial: 'no-ts-partial-empty-tuple',
  NoInfer: 'no-ts-noinfer-empty-tuple',
}

function collectEdit(
  lexed: LexedSource,
  edits: TextEdit[],
  re: RegExp,
  rule: TextEdit['rule'],
  useStrings: boolean,
  buildReplacement: (match: RegExpExecArray) => string,
  checkDotOffset = false,
): void {
  const haystack = useStrings ? lexed.codeWithStrings : lexed.codeText
  re.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(haystack)) !== null) {
    const start = match.index
    const checkAt = checkDotOffset ? start + match[0].indexOf('.') : start
    if (isOffsetInNonCode(lexed.nonCodeSpans, checkAt)) {
      continue
    }
    edits.push({
      start,
      end: start + match[0].length,
      replacement: buildReplacement(match),
      rule,
      ...(checkDotOffset ? { allowStringStart: true } : {}),
    })
  }
}

function collectPass59Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_SLICE_RE,
    'no-uint8array-empty-slice',
    false,
    () => 'new Uint8Array(0)',
  )
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_JOIN_RE,
    'no-uint8array-empty-join',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_TOSTR_RE,
    'no-uint8array-empty-tostring',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_LEN_RE,
    'no-uint8array-empty-length',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_OFFSET_RE,
    'no-uint8array-empty-byteoffset',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_REORDER_RE,
    'no-uint8array-empty-reorder',
    false,
    () => 'new Uint8Array(0)',
  )
  collectEdit(
    lexed,
    edits,
    STR_EMPTY_LOCALE_CMP_RE,
    'no-string-empty-localecompare-self',
    true,
    () => '0',
    true,
  )
  collectEdit(
    lexed,
    edits,
    STR_EMPTY_ISWELL_RE,
    'no-string-empty-iswellformed',
    true,
    () => 'true',
    true,
  )
  collectEdit(
    lexed,
    edits,
    STR_EMPTY_TOWELL_RE,
    'no-string-empty-towellformed',
    true,
    () => "''",
    true,
  )
  collectEdit(
    lexed,
    edits,
    MAP_FROM_EMPTY_SET_RE,
    'no-new-map-from-empty-set',
    false,
    () => 'new Map()',
  )
  collectEdit(
    lexed,
    edits,
    ARR_FROM_EMPTY_U8_RE,
    'no-array-from-empty-u8',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    SET_FROM_EMPTY_MAP_RE,
    'no-new-set-from-empty-map',
    false,
    () => 'new Set()',
  )
  collectEdit(
    lexed,
    edits,
    SET_FROM_EMPTY_U8_RE,
    'no-new-set-from-empty-u8',
    false,
    () => 'new Set()',
  )
  collectEdit(
    lexed,
    edits,
    NUM_ISINT_INF_RE,
    'no-number-isinteger-number-infinity',
    false,
    () => 'false',
  )
}

function collectPass60Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    TS_THIS_PARAM_PRIM_RE,
    'no-ts-this-parameter-type-prim',
    false,
    () => 'unknown',
  )
  collectEdit(
    lexed,
    edits,
    TS_OMIT_THIS_PARAM_PRIM_RE,
    'no-ts-omit-this-parameter-prim',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    TS_EXCLUDE_BIGINT_SYM_RE,
    'no-ts-exclude-bigint-symbol-disjoint',
    false,
    m => m[1]!.split(',')[0]!.trim(),
  )
  collectEdit(
    lexed,
    edits,
    TS_EXTRACT_BIGINT_SYM_RE,
    'no-ts-extract-bigint-symbol-disjoint',
    false,
    () => 'never',
  )
  TS_EMPTY_TUPLE_ID_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TS_EMPTY_TUPLE_ID_RE.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const rule = EMPTY_TUPLE_ID_MAP[m[1]!]
    if (!rule) {
      continue
    }
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: '[]',
      rule,
    })
  }
  collectEdit(
    lexed,
    edits,
    TS_READONLY_EMPTY_TUPLE_RE,
    'no-ts-readonly-empty-tuple',
    false,
    () => 'readonly []',
  )
}

export function collectPass57To61Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    BUF_EMPTY_EQUALS_RE,
    'no-buffer-alloc-zero-equals-empty',
    false,
    () => 'true',
  )
  collectEdit(
    lexed,
    edits,
    BUF_EMPTY_COMPARE_RE,
    'no-buffer-compare-empty-empty',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    BUF_CONCAT_SINGLE_EMPTY_RE,
    'no-buffer-concat-single-empty-alloc',
    false,
    () => 'Buffer.alloc(0)',
  )
  collectEdit(
    lexed,
    edits,
    ARR_FROM_EMPTY_USP_RE,
    'no-array-from-empty-urlsearchparams',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    ARR_FROM_EMPTY_HEADERS_RE,
    'no-array-from-empty-headers',
    false,
    () => '[]',
  )
  collectPass59Edits(lexed, edits)
  collectPass60Edits(lexed, edits)
}
