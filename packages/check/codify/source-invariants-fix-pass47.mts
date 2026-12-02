/**
 * @file Passes 47–51 deterministic `--fix` codemods for safe authored-source
 *   laws: Buffer/util/path empty-input folding, empty-collection spread/copy
 *   elimination, Math/Number/String.raw constants, and TypeScript
 *   `{}`/`unknown` utility simplifications.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass52To56Edits } from './source-invariants-fix-pass52.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const BUF_FROM_EMPTY_U8_RE =
  /\bBuffer\.from\s*\(\s*new\s+Uint8Array\s*\(\s*0\s*\)\s*\)/gu
const BUF_FROM_EMPTY_AB_RE =
  /\bBuffer\.from\s*\(\s*new\s+ArrayBuffer\s*\(\s*0\s*\)\s*\)/gu
const UTIL_FORMAT_EMPTY_RE = /\butil\.format\s*\(\s*\)/gu
const PATH_NAMESPACED_EMPTY_RE =
  /\bpath\.(?:posix\.|win32\.)?toNamespacedPath\s*\(\s*['"]['"]\s*\)/gu
const PATH_NORMALIZE_EMPTY_RE =
  /\bpath\.(?:posix\.|win32\.)?normalize\s*\(\s*['"]['"]\s*\)/gu
const ARR_FROM_EMPTY_SET_RE = /\bArray\.from\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/gu
const ARR_FROM_EMPTY_MAP_RE = /\bArray\.from\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/gu
const SPREAD_EMPTY_ARR_RE = /\[\s*\.\.\.\s*\[\s*\]\s*\]/gu
const SPREAD_EMPTY_OBJ_RE = /\{\s*\.\.\.\s*\{\s*\}\s*\}/gu
const OBJ_FROM_EMPTY_MAP_RE =
  /\bObject\.fromEntries\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/gu
const SET_FROM_EMPTY_SET_RE = /\bnew\s+Set\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/gu
const MAP_FROM_EMPTY_MAP_RE = /\bnew\s+Map\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/gu
const MATH_ABS_POS_LIT_RE = /\bMath\.abs\s*\(\s*([1-9]\d*(?:\.\d+)?)\s*\)/gu
const MATH_LOG_E_RE = /\bMath\.log\s*\(\s*Math\.E\s*\)/gu
const MATH_HYPOT_ZERO_ZERO_RE = /\bMath\.hypot\s*\(\s*0\s*,\s*0\s*\)/gu
const MATH_ATAN2_ZERO_ZERO_RE = /\bMath\.atan2\s*\(\s*0\s*,\s*0\s*\)/gu
const NUM_ISINT_NUM_NAN_RE =
  /\bNumber\.(?:isInteger|isSafeInteger)\s*\(\s*Number\.NaN\s*\)/gu
const NUM_ISFINITE_NUM_INF_RE =
  /\bNumber\.isFinite\s*\(\s*Number\.(?:POSITIVE|NEGATIVE)_INFINITY\s*\)/gu
const STRING_RAW_EMPTY_RE =
  /\bString\.raw\s*\(\s*\{\s*raw\s*:\s*\[\s*\]\s*\}\s*\)/gu
const TS_EMPTY_OBJ_PASS50_RE = /\b(NonNullable|Awaited)<\s*\{\s*\}\s*>/gu
const TS_UNKNOWN_PASS50_RE =
  /\b(ThisParameterType|OmitThisParameter|Awaited)<\s*unknown\s*>/gu

const EMPTY_OBJ_PASS50_MAP: Readonly<Record<string, TextEdit['rule']>> = {
  NonNullable: 'no-ts-nonnullable-empty-object',
  Awaited: 'no-ts-awaited-empty-object',
}

const UNKNOWN_PASS50_MAP: Readonly<Record<string, TextEdit['rule']>> = {
  ThisParameterType: 'no-ts-this-parameter-type-unknown',
  OmitThisParameter: 'no-ts-omit-this-parameter-unknown',
  Awaited: 'no-ts-awaited-unknown',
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

function collectPass49Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    ARR_FROM_EMPTY_SET_RE,
    'no-array-from-empty-set',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    ARR_FROM_EMPTY_MAP_RE,
    'no-array-from-empty-map',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    SPREAD_EMPTY_ARR_RE,
    'no-spread-empty-array-literal',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    SPREAD_EMPTY_OBJ_RE,
    'no-spread-empty-object-literal',
    false,
    () => '{}',
  )
  collectEdit(
    lexed,
    edits,
    OBJ_FROM_EMPTY_MAP_RE,
    'no-object-fromentries-empty-map',
    false,
    () => '{}',
  )
  collectEdit(
    lexed,
    edits,
    SET_FROM_EMPTY_SET_RE,
    'no-new-set-from-empty-set',
    false,
    () => 'new Set()',
  )
  collectEdit(
    lexed,
    edits,
    MAP_FROM_EMPTY_MAP_RE,
    'no-new-map-from-empty-map',
    false,
    () => 'new Map()',
  )
  collectEdit(
    lexed,
    edits,
    MATH_ABS_POS_LIT_RE,
    'no-math-abs-positive-literal',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    MATH_LOG_E_RE,
    'no-math-log-e-literal',
    false,
    () => '1',
  )
  collectEdit(
    lexed,
    edits,
    MATH_HYPOT_ZERO_ZERO_RE,
    'no-math-hypot-zero-zero',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_ATAN2_ZERO_ZERO_RE,
    'no-math-atan2-zero-zero',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    NUM_ISINT_NUM_NAN_RE,
    'no-number-isinteger-number-nan',
    false,
    () => 'false',
  )
  collectEdit(
    lexed,
    edits,
    NUM_ISFINITE_NUM_INF_RE,
    'no-number-isfinite-number-infinity',
    false,
    () => 'false',
  )
  collectEdit(
    lexed,
    edits,
    STRING_RAW_EMPTY_RE,
    'no-string-raw-empty-raw-array',
    false,
    () => "''",
  )
}

export function collectPass47To51Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    BUF_FROM_EMPTY_U8_RE,
    'no-buffer-from-empty-u8',
    false,
    () => 'Buffer.alloc(0)',
  )
  collectEdit(
    lexed,
    edits,
    BUF_FROM_EMPTY_AB_RE,
    'no-buffer-from-empty-arraybuffer',
    false,
    () => 'Buffer.alloc(0)',
  )
  collectEdit(
    lexed,
    edits,
    UTIL_FORMAT_EMPTY_RE,
    'no-util-format-empty-call',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    PATH_NAMESPACED_EMPTY_RE,
    'no-path-tonamespacedpath-empty',
    true,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    PATH_NORMALIZE_EMPTY_RE,
    'no-path-normalize-empty-string',
    true,
    () => "'.'",
  )
  collectPass49Edits(lexed, edits)
  collectMappedUtilityEdits(
    lexed,
    edits,
    TS_EMPTY_OBJ_PASS50_RE,
    EMPTY_OBJ_PASS50_MAP,
    '{}',
  )
  collectMappedUtilityEdits(
    lexed,
    edits,
    TS_UNKNOWN_PASS50_RE,
    UNKNOWN_PASS50_MAP,
    'unknown',
  )
  collectPass52To56Edits(lexed, edits)
}
