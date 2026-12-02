/**
 * @file Passes 17–21 deterministic `--fix` codemods for safe authored-source
 *   laws: URLSearchParams, structuredClone literals, fs chmod/mkdir octal
 *   modes, TypedArray/String/Math/Array simplifications, redundant TS utility
 *   nesting, negated booleans, Node 26 import attributes, and ESM `'use
 *   strict'` removal.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass22To26Edits } from './source-invariants-fix-pass22.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const URL_SEARCHPARAMS_QMARK_RE = /(\bnew\s+URLSearchParams\s*\(\s*['"])\?/gu
const STRUCTURED_CLONE_LIT_RE =
  /\bstructuredClone\s*\(\s*(['"][^'"\n]*['"]|\d+|true|false|null|undefined)\s*\)/gu
const FS_CHMOD_STR_OCTAL_RE =
  /(\bchmod(?:Sync)?\s*\([^,\n]+,\s*)['"](0?[0-7]{3,4})['"](\s*\))/gu
const FS_MKDIR_STR_OCTAL_RE =
  /(\bmkdir(?:Sync)?\s*\([^,\n]+,\s*)['"](0?[0-7]{3,4})['"](\s*\))/gu
const TYPED_ARRAY_FROM_EMPTY_RE =
  /\b(Uint8|Int32|Float64)Array\.from\s*\(\s*\[\s*\]\s*\)/gu
const STRING_FROM_CHARCODE_EMPTY_RE =
  /\bString\.from(?:CharCode|CodePoint)\s*\(\s*\)/gu
const MATH_SIGN_DOUBLE_RE =
  /\bMath\.sign\s*\(\s*Math\.sign\s*\(\s*([^()\n]+?)\s*\)\s*\)/gu
const ARRAY_WITH_NEG_ZERO_RE = /\.with\s*\(\s*-0\s*,/gu
const TS_NESTED_UTILITY_RE =
  /\b(Partial|Required|Readonly|NonNullable|Promise)<\s*\1<\s*([^<>\n]+?)\s*>\s*>/gu
const NEGATED_BOOL_LIT_RE = /(?<!!)!\s*(true|false)\b/gu
const IMPORT_ASSERT_ATTR_RE = /\bassert(\s*\{\s*type\s*:)/gu

function normalizeOctalDigits(raw: string): string {
  return raw.length === 4 && raw.startsWith('0') ? raw.slice(1) : raw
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

export function collectPass17To21Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    URL_SEARCHPARAMS_QMARK_RE,
    'no-url-searchparams-leading-qmark-literal',
    true,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    STRUCTURED_CLONE_LIT_RE,
    'no-structured-clone-primitive-literal',
    true,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    FS_CHMOD_STR_OCTAL_RE,
    'no-fs-chmod-string-octal-arg',
    true,
    m => `${m[1]!}0o${normalizeOctalDigits(m[2]!)}${m[3]!}`,
  )
  collectEdit(
    lexed,
    edits,
    FS_MKDIR_STR_OCTAL_RE,
    'no-fs-mkdir-string-octal-arg',
    true,
    m => `${m[1]!}0o${normalizeOctalDigits(m[2]!)}${m[3]!}`,
  )
  collectEdit(
    lexed,
    edits,
    TYPED_ARRAY_FROM_EMPTY_RE,
    'no-typed-array-from-empty',
    false,
    m => `new ${m[1]!}Array(0)`,
  )
  collectEdit(
    lexed,
    edits,
    STRING_FROM_CHARCODE_EMPTY_RE,
    'no-string-from-charcode-empty',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    MATH_SIGN_DOUBLE_RE,
    'no-math-sign-double-call',
    false,
    m => `Math.sign(${m[1]!})`,
  )
  collectEdit(
    lexed,
    edits,
    ARRAY_WITH_NEG_ZERO_RE,
    'no-array-with-negative-zero',
    false,
    () => '.with(0,',
  )
  TS_NESTED_UTILITY_RE.lastIndex = 0
  let utilMatch: RegExpExecArray | null
  while ((utilMatch = TS_NESTED_UTILITY_RE.exec(lexed.codeText)) !== null) {
    const start = utilMatch.index
    if (isOffsetInNonCode(lexed.nonCodeSpans, start)) {
      continue
    }
    const kind = utilMatch[1]!
    const rule: TextEdit['rule'] =
      kind === 'Partial'
        ? 'no-ts-partial-of-partial'
        : kind === 'Required'
          ? 'no-ts-required-of-required'
          : kind === 'Readonly'
            ? 'no-ts-readonly-of-readonly'
            : kind === 'Promise'
              ? 'no-ts-promise-of-promise'
              : 'no-ts-nonnullable-of-nonnullable'
    edits.push({
      start,
      end: start + utilMatch[0].length,
      replacement: `${kind}<${utilMatch[2]!}>`,
      rule,
    })
  }
  collectEdit(
    lexed,
    edits,
    NEGATED_BOOL_LIT_RE,
    'no-negated-boolean-literal',
    false,
    m => (m[1] === 'true' ? 'false' : 'true'),
  )
  collectEdit(
    lexed,
    edits,
    IMPORT_ASSERT_ATTR_RE,
    'no-import-attributes-assert-keyword',
    false,
    m => `with${m[1]!}`,
  )
  collectPass22To26Edits(lexed, edits)
}
