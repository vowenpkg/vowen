/**
 * @file Passes 37–41 deterministic `--fix` codemods for safe authored-source
 *   laws: util/Buffer/Intl/Headers/URLSearchParams/TypedArray/Reflect/Object,
 *   Math constants, nested primitive coercion, TS string-case/Pick/NonNullable,
 *   `!!Boolean(...)`, and constant `JSON.stringify` literals.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass42To46Edits } from './source-invariants-fix-pass42.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const STRIPVT_EMPTY_RE = /\bstripVTControlCharacters\s*\(\s*['"]['"]\s*\)/gu
const BUFFER_FROM_EMPTY_ENC_RE =
  /\bBuffer\.from\s*\(\s*['"]['"]\s*,\s*['"][a-z0-9-]+['"]\s*\)/gu
const INTL_LOCALES_EMPTY_RE =
  /\bIntl\.[A-Za-z]+\.supportedLocalesOf\s*\(\s*\[\s*\]\s*\)/gu
const NEW_HEADERS_EMPTY_ARR_RE = /\bnew\s+Headers\s*\(\s*\[\s*\]\s*\)/gu
const REFLECT_OWNKEYS_EMPTY_RE = /\bReflect\.ownKeys\s*\(\s*\{\s*\}\s*\)/gu
const MATH_CLZ32_ONE_NEG_RE = /\bMath\.clz32\s*\(\s*(1|-1)\s*\)/gu
const MATH_LOG2_TWO_RE = /\bMath\.log2\s*\(\s*2\s*\)/gu
const MATH_LOG10_TEN_RE = /\bMath\.log10\s*\(\s*10\s*\)/gu
const MATH_SIGN_LIT_RE = /\bMath\.sign\s*\(\s*(0|1|-1)\s*\)/gu
const MATH_CBRT_NEG_ONE_RE = /\bMath\.cbrt\s*\(\s*-1\s*\)/gu
const OBJ_OWN_DESC_EMPTY_RE =
  /\bObject\.getOwnPropertyDescriptors\s*\(\s*\{\s*\}\s*\)/gu
const TYPED_ARR_FROM_EMPTY_STR_RE =
  /\b(Uint8|Int32|Float64)Array\.from\s*\(\s*['"]['"]\s*\)/gu
const NEW_SEARCHPARAMS_EMPTY_ARR_RE =
  /\bnew\s+URLSearchParams\s*\(\s*\[\s*\]\s*\)/gu
const DOUBLE_COERCE_RE =
  /\b(Boolean|String|Number)\s*\(\s*\1\s*\(\s*([^()\n]+?)\s*\)\s*\)/gu
const TS_CASE_EMPTY_RE =
  /\b(Uppercase|Lowercase|Capitalize|Uncapitalize)<\s*['"]['"]\s*>/gu
const TS_PICK_KEYOF_SELF_RE =
  /\bPick<\s*([A-Za-z_$][\w$]*)\s*,\s*keyof\s+\1\s*>/gu
const TS_NONNULLABLE_PRIM_RE =
  /\bNonNullable<\s*(string|number|boolean|symbol|bigint)\s*>/gu
const DOUBLE_BANG_BOOL_RE = /!!\s*(Boolean\s*\()/gu
const JSON_STR_NULL_RE = /\bJSON\.stringify\s*\(\s*null\s*\)/gu
const JSON_STR_BOOL_RE = /\bJSON\.stringify\s*\(\s*(true|false)\s*\)/gu
const JSON_STR_EMPTY_OBJ_RE = /\bJSON\.stringify\s*\(\s*\{\s*\}\s*\)/gu
const JSON_STR_EMPTY_ARR_RE = /\bJSON\.stringify\s*\(\s*\[\s*\]\s*\)/gu
const JSON_STR_EMPTY_STR_RE = /\bJSON\.stringify\s*\(\s*['"]['"]\s*\)/gu

const CASE_EMPTY_RULE_MAP: Readonly<Record<string, TextEdit['rule']>> = {
  Uppercase: 'no-ts-uppercase-empty-literal',
  Lowercase: 'no-ts-lowercase-empty-literal',
  Capitalize: 'no-ts-capitalize-empty-literal',
  Uncapitalize: 'no-ts-uncapitalize-empty-literal',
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

function collectPass39MathEdits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    MATH_CLZ32_ONE_NEG_RE,
    'no-math-clz32-one-or-neg-one',
    false,
    m => (m[1] === '1' ? '31' : '0'),
  )
  collectEdit(
    lexed,
    edits,
    MATH_LOG2_TWO_RE,
    'no-math-log2-two-literal',
    false,
    () => '1',
  )
  collectEdit(
    lexed,
    edits,
    MATH_LOG10_TEN_RE,
    'no-math-log10-ten-literal',
    false,
    () => '1',
  )
  collectEdit(
    lexed,
    edits,
    MATH_SIGN_LIT_RE,
    'no-math-sign-literal',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    MATH_CBRT_NEG_ONE_RE,
    'no-math-cbrt-neg-one',
    false,
    () => '-1',
  )
}

function collectPass40And41Edits(lexed: LexedSource, edits: TextEdit[]): void {
  TS_CASE_EMPTY_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TS_CASE_EMPTY_RE.exec(lexed.codeWithStrings)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const rule = CASE_EMPTY_RULE_MAP[m[1]!]
    if (!rule) {
      continue
    }
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: "''",
      rule,
    })
  }
  collectEdit(
    lexed,
    edits,
    TS_PICK_KEYOF_SELF_RE,
    'no-ts-pick-keyof-same-ident',
    false,
    match => match[1]!,
  )
  collectEdit(
    lexed,
    edits,
    TS_NONNULLABLE_PRIM_RE,
    'no-ts-nonnullable-primitive',
    false,
    match => match[1]!,
  )
  collectEdit(
    lexed,
    edits,
    DOUBLE_BANG_BOOL_RE,
    'no-double-bang-boolean-call',
    false,
    match => match[1]!,
  )
  collectEdit(
    lexed,
    edits,
    JSON_STR_NULL_RE,
    'no-json-stringify-null-literal',
    false,
    () => "'null'",
  )
  collectEdit(
    lexed,
    edits,
    JSON_STR_BOOL_RE,
    'no-json-stringify-boolean-literal',
    false,
    match => `'${match[1]!}'`,
  )
  collectEdit(
    lexed,
    edits,
    JSON_STR_EMPTY_OBJ_RE,
    'no-json-stringify-empty-object',
    false,
    () => "'{}'",
  )
  collectEdit(
    lexed,
    edits,
    JSON_STR_EMPTY_ARR_RE,
    'no-json-stringify-empty-array',
    false,
    () => "'[]'",
  )
  collectEdit(
    lexed,
    edits,
    JSON_STR_EMPTY_STR_RE,
    'no-json-stringify-empty-string',
    true,
    () => `'""'`,
  )
}

export function collectPass37To41Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    STRIPVT_EMPTY_RE,
    'no-util-stripvt-empty-string',
    true,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    BUFFER_FROM_EMPTY_ENC_RE,
    'no-buffer-from-empty-encoded-string',
    true,
    () => 'Buffer.alloc(0)',
  )
  collectEdit(
    lexed,
    edits,
    INTL_LOCALES_EMPTY_RE,
    'no-intl-supported-locales-empty',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    NEW_HEADERS_EMPTY_ARR_RE,
    'no-new-headers-empty-array',
    false,
    () => 'new Headers()',
  )
  collectEdit(
    lexed,
    edits,
    REFLECT_OWNKEYS_EMPTY_RE,
    'no-reflect-ownkeys-empty-object',
    false,
    () => '[]',
  )
  collectEdit(
    lexed,
    edits,
    OBJ_OWN_DESC_EMPTY_RE,
    'no-object-getownpropertydescriptors-empty',
    false,
    () => '{}',
  )
  collectEdit(
    lexed,
    edits,
    TYPED_ARR_FROM_EMPTY_STR_RE,
    'no-typed-array-from-empty-string',
    true,
    m => `new ${m[1]!}Array(0)`,
  )
  collectEdit(
    lexed,
    edits,
    NEW_SEARCHPARAMS_EMPTY_ARR_RE,
    'no-new-urlsearchparams-empty-array',
    false,
    () => 'new URLSearchParams()',
  )
  collectEdit(
    lexed,
    edits,
    DOUBLE_COERCE_RE,
    'no-double-primitive-coercion-call',
    false,
    m => `${m[1]!}(${m[2]!})`,
  )
  collectPass39MathEdits(lexed, edits)
  collectPass40And41Edits(lexed, edits)
  collectPass42To46Edits(lexed, edits)
}
