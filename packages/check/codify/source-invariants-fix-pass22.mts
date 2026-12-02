/**
 * @file Passes 22–26 deterministic `--fix` codemods for safe authored-source
 *   laws: URL protocol colon, empty Blob, empty-array literal folding, Math
 *   constant/idempotent folding, and TypeScript utility/primitive/never
 *   cleanup.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass27To31Edits } from './source-invariants-fix-pass27.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const URL_PROTOCOL_NO_COLON_RE =
  /(\.protocol\s*[!=]==\s*)(['"])(http|https|file|ws|wss)\2/gu
const BLOB_EMPTY_ARRAY_RE = /\bnew\s+Blob\s*\(\s*\[\s*\]\s*\)/gu
const EMPTY_ARR_JOIN_RE = /\[\s*\]\.join\s*\([^)\n]*\)/gu
const EMPTY_ARR_INCLUDES_RE = /\[\s*\]\.includes\s*\([^)\n]*\)/gu
const EMPTY_ARR_INDEXOF_RE = /\[\s*\]\.indexOf\s*\([^)\n]*\)/gu
const EMPTY_ARR_AT_RE = /\[\s*\]\.at\s*\([^)\n]*\)/gu
const MATH_CLZ32_ZERO_RE = /\bMath\.clz32\s*\(\s*0\s*\)/gu
const MATH_FROUND_DOUBLE_RE =
  /\bMath\.fround\s*\(\s*Math\.fround\s*\(\s*([^()\n]+?)\s*\)\s*\)/gu
const TS_NESTED_CASE_AWAITED_RE =
  /\b(Awaited|Uppercase|Lowercase)<\s*\1<\s*((?:[^<>\n]|<[^<>\n]+>)+?)\s*>\s*>/gu
const TS_PRIMITIVE_WRAPPER_RE =
  /\b(Readonly|Partial|Required)<\s*(string|number|boolean|null|undefined|void|symbol|bigint)\s*>/gu
const TS_NONNULLABLE_NULL_RE = /\bNonNullable<\s*(?:null|undefined)\s*>/gu
const TS_NEVER_UNION_RE =
  /\bnever\s*\|\s*(string|number|boolean)\b|\b(string|number|boolean)\s*\|\s*never\b/gu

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

function collectNestedCaseAwaitedEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  TS_NESTED_CASE_AWAITED_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TS_NESTED_CASE_AWAITED_RE.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const kind = m[1]!
    const rule: TextEdit['rule'] =
      kind === 'Awaited'
        ? 'no-ts-awaited-of-awaited'
        : kind === 'Uppercase'
          ? 'no-ts-uppercase-of-uppercase'
          : 'no-ts-lowercase-of-lowercase'
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: `${kind}<${m[2]!}>`,
      rule,
    })
  }
}

function collectPrimitiveWrapperEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  TS_PRIMITIVE_WRAPPER_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TS_PRIMITIVE_WRAPPER_RE.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const kind = m[1]!
    const rule: TextEdit['rule'] =
      kind === 'Readonly'
        ? 'no-ts-readonly-primitive-alias'
        : kind === 'Partial'
          ? 'no-ts-partial-primitive-alias'
          : 'no-ts-required-primitive-alias'
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: m[2]!,
      rule,
    })
  }
}

export function collectPass22To26Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    URL_PROTOCOL_NO_COLON_RE,
    'no-url-protocol-missing-colon',
    true,
    m => `${m[1]!}${m[2]!}${m[3]!}:${m[2]!}`,
  )
  collectEdit(
    lexed,
    edits,
    BLOB_EMPTY_ARRAY_RE,
    'no-blob-empty-array-only',
    false,
    () => 'new Blob()',
  )
  collectEdit(
    lexed,
    edits,
    EMPTY_ARR_JOIN_RE,
    'no-array-join-empty-literal',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    EMPTY_ARR_INCLUDES_RE,
    'no-array-includes-empty-literal',
    false,
    () => 'false',
  )
  collectEdit(
    lexed,
    edits,
    EMPTY_ARR_INDEXOF_RE,
    'no-array-indexof-empty-literal',
    false,
    () => '-1',
  )
  collectEdit(
    lexed,
    edits,
    EMPTY_ARR_AT_RE,
    'no-array-at-empty-literal',
    false,
    () => 'undefined',
  )
  collectEdit(
    lexed,
    edits,
    MATH_CLZ32_ZERO_RE,
    'no-math-clz32-zero-literal',
    false,
    () => '32',
  )
  collectEdit(
    lexed,
    edits,
    MATH_FROUND_DOUBLE_RE,
    'no-math-fround-double-call',
    false,
    m => `Math.fround(${m[1]!})`,
  )
  collectNestedCaseAwaitedEdits(lexed, edits)
  collectPrimitiveWrapperEdits(lexed, edits)
  collectEdit(
    lexed,
    edits,
    TS_NONNULLABLE_NULL_RE,
    'no-ts-nonnullable-null-only',
    false,
    () => 'never',
  )
  collectEdit(
    lexed,
    edits,
    TS_NEVER_UNION_RE,
    'no-ts-never-union-redundant',
    false,
    m => m[1] ?? m[2]!,
  )
  collectPass27To31Edits(lexed, edits)
}
