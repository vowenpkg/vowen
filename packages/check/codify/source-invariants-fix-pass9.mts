/**
 * @file Pass 9 deterministic `--fix` codemods for safe authored-source laws:
 *   union `(A | B)[]` → `Array<A | B>`, explicit `Number.parseInt(x, 10)`
 *   radix, and stray double semicolons `;;` → `;`.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass12To16Edits } from './source-invariants-fix-pass12.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const ARRAY_TYPE_UNION_RE = /\(([^()\n|]+\|[^()\n]+)\)\[\]/gu
const PARSEINT_MISSING_RADIX_RE =
  /\bNumber\.parseInt\s*\(\s*([^(),\n]+?)\s*\)/gu
const DOUBLE_SEMICOLON_RE = /;;([ \t]*)$/gmu
const ARRAY_TYPE_OBJECT_RE = /(\{[^{}\n]+\})\[\]/gu
const OBJECT_IS_NAN_RE = /\bObject\.is\s*\(\s*([^,\n]+?)\s*,\s*NaN\s*\)/gu
const DOUBLE_NOT_BOOL_LIT_RE = /!!\s*(true|false)\b/gu
const ARRAY_FROM_EMPTY_RE = /\bArray\.from\s*\(\s*\[\s*\]\s*\)/gu
const TS_BOXED_WRAPPER_RE =
  /((?:\b(?:const|let|type|interface)\s+[A-Za-z_$][\w$]*|[(,]\s*[A-Za-z_$][\w$]*\??|\))\s*:\s*)(String|Number|Boolean|Symbol|Object)\b(?!\s*[.(<])/gu
const UTF8_HYPHEN_NODE_RE =
  /((?:\bBuffer\.from|\b(?:read|write|append)File(?:Sync)?|\.toString)\s*\([^)\n]*)(['"])utf-8\2/gu
const ZLIB_STRATEGY_CONSTANT_RE =
  /\bzlib\.(Z_FIXED|Z_RLE|Z_HUFFMAN_ONLY|Z_FILTERED|Z_DEFAULT_STRATEGY)\b/gu
const BOOLEAN_CTOR_LITERAL_RE =
  /\bBoolean\s*\(\s*(true|false|null|undefined|0|1)\s*\)/gu

function collectCodeEdit(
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

export function collectPass9Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectCodeEdit(
    lexed,
    edits,
    ARRAY_TYPE_UNION_RE,
    'no-array-type-union-brackets',
    true,
    m => `Array<${m[1]!.trim()}>`,
  )
  collectCodeEdit(
    lexed,
    edits,
    PARSEINT_MISSING_RADIX_RE,
    'no-parseint-missing-radix',
    true,
    m => `Number.parseInt(${m[1]!}, 10)`,
  )
  collectCodeEdit(
    lexed,
    edits,
    DOUBLE_SEMICOLON_RE,
    'no-double-semicolon',
    false,
    m => `;${m[1]!}`,
  )
  collectCodeEdit(
    lexed,
    edits,
    ARRAY_TYPE_OBJECT_RE,
    'no-array-type-object-brackets',
    true,
    m => `Array<${m[1]!}>`,
  )
  collectCodeEdit(
    lexed,
    edits,
    OBJECT_IS_NAN_RE,
    'no-object-is-nan',
    false,
    m => `Number.isNaN(${m[1]!})`,
  )
  collectCodeEdit(
    lexed,
    edits,
    DOUBLE_NOT_BOOL_LIT_RE,
    'no-redundant-double-not-boolean-literal',
    false,
    m => m[1]!,
  )
  collectCodeEdit(
    lexed,
    edits,
    ARRAY_FROM_EMPTY_RE,
    'no-array-from-empty-literal',
    false,
    () => '[]',
  )
  collectCodeEdit(
    lexed,
    edits,
    TS_BOXED_WRAPPER_RE,
    'no-ts-boxed-wrapper-type',
    false,
    m => `${m[1]!}${m[2]!.toLowerCase()}`,
  )
  collectCodeEdit(
    lexed,
    edits,
    UTF8_HYPHEN_NODE_RE,
    'no-utf8-hyphen-node-encoding',
    true,
    m => `${m[1]!}${m[2]!}utf8${m[2]!}`,
  )
  collectCodeEdit(
    lexed,
    edits,
    ZLIB_STRATEGY_CONSTANT_RE,
    'no-deprecated-zlib-strategy-constants',
    false,
    m => `zlib.constants.${m[1]!}`,
  )
  collectCodeEdit(
    lexed,
    edits,
    BOOLEAN_CTOR_LITERAL_RE,
    'no-boolean-constructor-literal',
    false,
    m => (m[1] === 'true' || m[1] === '1' ? 'true' : 'false'),
  )
  collectPass12To16Edits(lexed, edits)
}
