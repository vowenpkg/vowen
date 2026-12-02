/**
 * @file Passes 27–31 deterministic `--fix` codemods for safe authored-source
 *   laws: Headers/TransformStream/URLSearchParams/AbortController/path cleanup,
 *   empty-array/Object-lock/Math folding, and TypeScript utility/never/Awaited
 *   simplification.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass32To36Edits } from './source-invariants-fix-pass32.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const NEW_HEADERS_EMPTY_RE = /\bnew\s+Headers\s*\(\s*\{\s*\}\s*\)/gu
const NEW_TRANSFORM_EMPTY_RE = /\bnew\s+TransformStream\s*\(\s*\{\s*\}\s*\)/gu
const NEW_SEARCHPARAMS_EMPTY_OBJ_RE =
  /\bnew\s+URLSearchParams\s*\(\s*\{\s*\}\s*\)/gu
const NEW_SEARCHPARAMS_EMPTY_STR_RE =
  /\bnew\s+URLSearchParams\s*\(\s*['"]['"]\s*\)/gu
const ABORT_UNDEFINED_RE = /\.abort\s*\(\s*undefined\s*\)/gu
const PATH_ISABSOLUTE_EMPTY_RE =
  /\bpath\.(?:posix\.|win32\.)?isAbsolute\s*\(\s*['"]['"]\s*\)/gu
const PATH_FORMAT_EMPTY_RE =
  /\bpath\.(?:posix\.|win32\.)?format\s*\(\s*\{\s*\}\s*\)/gu
const EMPTY_ARR_LASTINDEXOF_RE = /\[\s*\]\.lastIndexOf\s*\([^)\n]*\)/gu
const EMPTY_ARR_TOSPLICED_RE = /\[\s*\]\.toSpliced\s*\(\s*\d+\s*,\s*\d+\s*\)/gu
const OBJECT_DOUBLE_LOCK_RE =
  /\bObject\.(freeze|seal|preventExtensions)\s*\(\s*Object\.\1\s*\(\s*([^()\n]+?)\s*\)\s*\)/gu
const MATH_COS_ZERO_RE = /\bMath\.cos\s*\(\s*0\s*\)/gu
const MATH_COSH_ZERO_RE = /\bMath\.cosh\s*\(\s*0\s*\)/gu
const MATH_LOG1P_ZERO_RE = /\bMath\.log1p\s*\(\s*0\s*\)/gu
const MATH_EXPM1_ZERO_RE = /\bMath\.expm1\s*\(\s*0\s*\)/gu
const MATH_CBRT_ZERO_ONE_RE = /\bMath\.cbrt\s*\(\s*(0|1)\s*\)/gu
const MATH_SQRT_ZERO_ONE_RE = /\bMath\.sqrt\s*\(\s*(0|1)\s*\)/gu
const MATH_LOG2_10_ONE_RE = /\bMath\.(?:log2|log10)\s*\(\s*1\s*\)/gu
const TS_NESTED_CAP_NOINFER_RE =
  /\b(Capitalize|Uncapitalize|NoInfer)<\s*\1<\s*((?:[^<>\n]|<[^<>\n]+>)+?)\s*>\s*>/gu
const TS_UTILITY_NEVER_RE = /\b(Required|Partial|NonNullable)<\s*never\s*>/gu
const TS_AWAITED_PRIMITIVE_RE =
  /\bAwaited<\s*(string|number|boolean|null|undefined|void|symbol|bigint)\s*>/gu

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

function collectObjectDoubleLockEdits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  OBJECT_DOUBLE_LOCK_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = OBJECT_DOUBLE_LOCK_RE.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const fn = m[1]!
    const rule: TextEdit['rule'] =
      fn === 'freeze'
        ? 'no-object-freeze-double-call'
        : fn === 'seal'
          ? 'no-object-seal-double-call'
          : 'no-object-preventextensions-double-call'
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: `Object.${fn}(${m[2]!})`,
      rule,
    })
  }
}

function collectPass30TsEdits(lexed: LexedSource, edits: TextEdit[]): void {
  TS_NESTED_CAP_NOINFER_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TS_NESTED_CAP_NOINFER_RE.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const kind = m[1]!
    const rule: TextEdit['rule'] =
      kind === 'Capitalize'
        ? 'no-ts-capitalize-of-capitalize'
        : kind === 'Uncapitalize'
          ? 'no-ts-uncapitalize-of-uncapitalize'
          : 'no-ts-noinfer-of-noinfer'
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: `${kind}<${m[2]!}>`,
      rule,
    })
  }

  TS_UTILITY_NEVER_RE.lastIndex = 0
  while ((m = TS_UTILITY_NEVER_RE.exec(lexed.codeText)) !== null) {
    if (isOffsetInNonCode(lexed.nonCodeSpans, m.index)) {
      continue
    }
    const kind = m[1]!
    const rule: TextEdit['rule'] =
      kind === 'Required'
        ? 'no-ts-required-never'
        : kind === 'Partial'
          ? 'no-ts-partial-never'
          : 'no-ts-nonnullable-never'
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      replacement: 'never',
      rule,
    })
  }

  collectEdit(
    lexed,
    edits,
    TS_AWAITED_PRIMITIVE_RE,
    'no-ts-awaited-primitive',
    false,
    match => match[1]!,
  )
}

function collectPass29MathEdits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    MATH_COS_ZERO_RE,
    'no-math-cos-zero-literal',
    false,
    () => '1',
  )
  collectEdit(
    lexed,
    edits,
    MATH_COSH_ZERO_RE,
    'no-math-cosh-zero-literal',
    false,
    () => '1',
  )
  collectEdit(
    lexed,
    edits,
    MATH_LOG1P_ZERO_RE,
    'no-math-log1p-zero-literal',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_EXPM1_ZERO_RE,
    'no-math-expm1-zero-literal',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    MATH_CBRT_ZERO_ONE_RE,
    'no-math-cbrt-zero-or-one',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    MATH_SQRT_ZERO_ONE_RE,
    'no-math-sqrt-zero-or-one',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    MATH_LOG2_10_ONE_RE,
    'no-math-log2-log10-one-literal',
    false,
    () => '0',
  )
}

export function collectPass27To31Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    NEW_HEADERS_EMPTY_RE,
    'no-new-headers-empty-object',
    false,
    () => 'new Headers()',
  )
  collectEdit(
    lexed,
    edits,
    NEW_TRANSFORM_EMPTY_RE,
    'no-transform-stream-empty-arg',
    false,
    () => 'new TransformStream()',
  )
  collectEdit(
    lexed,
    edits,
    NEW_SEARCHPARAMS_EMPTY_OBJ_RE,
    'no-url-searchparams-empty-object',
    false,
    () => 'new URLSearchParams()',
  )
  collectEdit(
    lexed,
    edits,
    NEW_SEARCHPARAMS_EMPTY_STR_RE,
    'no-url-searchparams-empty-string',
    true,
    () => 'new URLSearchParams()',
  )
  collectEdit(
    lexed,
    edits,
    ABORT_UNDEFINED_RE,
    'no-abort-controller-abort-undefined',
    false,
    () => '.abort()',
  )
  collectEdit(
    lexed,
    edits,
    PATH_ISABSOLUTE_EMPTY_RE,
    'no-path-isabsolute-empty-string',
    true,
    () => 'false',
  )
  collectEdit(
    lexed,
    edits,
    PATH_FORMAT_EMPTY_RE,
    'no-path-format-empty-object',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    EMPTY_ARR_LASTINDEXOF_RE,
    'no-array-lastindexof-empty-literal',
    false,
    () => '-1',
  )
  collectEdit(
    lexed,
    edits,
    EMPTY_ARR_TOSPLICED_RE,
    'no-array-tospliced-empty-no-insert',
    false,
    () => '[]',
  )
  collectObjectDoubleLockEdits(lexed, edits)
  collectPass29MathEdits(lexed, edits)
  collectPass30TsEdits(lexed, edits)
  collectPass32To36Edits(lexed, edits)
}
