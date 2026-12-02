/**
 * @file Passes 52–56 deterministic `--fix` codemods for safe authored-source
 *   laws: empty Buffer/URLSearchParams/path/crc32 folds, ES2025 Float16/Base64/
 *   Hex & empty byteLength/size folding, `Atomics.isLockFree(0)`, and
 *   TypeScript `unknown`/unit utility-type simplifications.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass57To61Edits } from './source-invariants-fix-pass57.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const BUF_FROM_EMPTY_ALLOC_RE =
  /\bBuffer\.from\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/gu
const USP_EMPTY_TOSTRING_RE =
  /\bnew\s+URLSearchParams\s*\(\s*\)\.toString\s*\(\s*\)/gu
const PATH_REL_EMPTY_EMPTY_RE =
  /\bpath\.(?:posix\.|win32\.)?relative\s*\(\s*['"]['"]\s*,\s*['"]['"]\s*\)/gu
const CRC32_EMPTY_BUF_RE = /\bcrc32\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/gu
const F16_OF_EMPTY_RE = /\bFloat16Array\.of\s*\(\s*\)/gu
const F16_FROM_EMPTY_RE = /\bFloat16Array\.from\s*\(\s*\[\s*\]\s*\)/gu
const MATH_F16ROUND_01_RE = /\bMath\.f16round\s*\(\s*(0|1)\s*\)/gu
const U8_FROM_B64_EMPTY_RE = /\bUint8Array\.fromBase64\s*\(\s*['"]['"]\s*\)/gu
const U8_FROM_HEX_EMPTY_RE = /\bUint8Array\.fromHex\s*\(\s*['"]['"]\s*\)/gu
const U8_EMPTY_TO_B64_RE =
  /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.toBase64\s*\(\s*\)/gu
const U8_EMPTY_TO_HEX_RE = /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.toHex\s*\(\s*\)/gu
const USP_EMPTY_SIZE_RE = /\bnew\s+URLSearchParams\s*\(\s*\)\.size\b/gu
const AB_ZERO_BYTELEN_RE = /\bnew\s+ArrayBuffer\s*\(\s*0\s*\)\.byteLength\b/gu
const U8_ZERO_BYTELEN_RE = /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.byteLength\b/gu
const DV_EMPTY_BYTELEN_RE =
  /\bnew\s+DataView\s*\(\s*new\s+ArrayBuffer\s*\(\s*0\s*\)\s*\)\.byteLength\b/gu
const U8_FROM_EMPTY_SET_RE =
  /\bUint8Array\.from\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/gu
const NEW_SET_EMPTY_STR_RE = /\bnew\s+Set\s*\(\s*['"]['"]\s*\)/gu
const ATOMICS_LOCKFREE_ZERO_RE = /\bAtomics\.isLockFree\s*\(\s*0\s*\)/gu
const TS_NOINFER_UNKNOWN_RE = /\bNoInfer<\s*unknown\s*>/gu
const TS_THIS_PARAM_UNIT_RE =
  /\bThisParameterType<\s*(?:void|null|undefined)\s*>/gu
const TS_OMIT_THIS_PARAM_UNIT_RE =
  /\bOmitThisParameter<\s*(void|null|undefined)\s*>/gu
const TS_AWAITED_PROMISE_UNKNOWN_RE =
  /\bAwaited<\s*Promise<\s*unknown\s*>\s*>/gu
const TS_AWAITED_PROMISE_EMPTY_OBJ_RE =
  /\bAwaited<\s*Promise<\s*\{\s*\}\s*>\s*>/gu
const TS_EXCLUDE_DISJOINT_UNITS_RE =
  /\bExclude<\s*(null\s*,\s*undefined|undefined\s*,\s*null|void\s*,\s*null)\s*>/gu
const TS_EXTRACT_DISJOINT_UNITS_RE =
  /\bExtract<\s*(?:null\s*,\s*undefined|undefined\s*,\s*null|void\s*,\s*null)\s*>/gu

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

function collectPass54Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    F16_OF_EMPTY_RE,
    'no-float16-array-of-empty',
    false,
    () => 'new Float16Array(0)',
  )
  collectEdit(
    lexed,
    edits,
    F16_FROM_EMPTY_RE,
    'no-float16-array-from-empty',
    false,
    () => 'new Float16Array(0)',
  )
  collectEdit(
    lexed,
    edits,
    MATH_F16ROUND_01_RE,
    'no-math-f16round-zero-or-one',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    U8_FROM_B64_EMPTY_RE,
    'no-uint8array-from-base64-empty',
    true,
    () => 'new Uint8Array(0)',
  )
  collectEdit(
    lexed,
    edits,
    U8_FROM_HEX_EMPTY_RE,
    'no-uint8array-from-hex-empty',
    true,
    () => 'new Uint8Array(0)',
  )
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_TO_B64_RE,
    'no-uint8array-empty-tobase64',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    U8_EMPTY_TO_HEX_RE,
    'no-uint8array-empty-tohex',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    USP_EMPTY_SIZE_RE,
    'no-new-urlsearchparams-empty-size',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    AB_ZERO_BYTELEN_RE,
    'no-new-arraybuffer-zero-bytelength',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    U8_ZERO_BYTELEN_RE,
    'no-new-uint8array-zero-bytelength',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    DV_EMPTY_BYTELEN_RE,
    'no-new-dataview-empty-bytelength',
    false,
    () => '0',
  )
  collectEdit(
    lexed,
    edits,
    U8_FROM_EMPTY_SET_RE,
    'no-uint8array-from-empty-set',
    false,
    () => 'new Uint8Array(0)',
  )
  collectEdit(
    lexed,
    edits,
    NEW_SET_EMPTY_STR_RE,
    'no-new-set-empty-string',
    true,
    () => 'new Set()',
  )
  collectEdit(
    lexed,
    edits,
    ATOMICS_LOCKFREE_ZERO_RE,
    'no-atomics-islockfree-zero',
    false,
    () => 'false',
  )
}

function collectPass55Edits(lexed: LexedSource, edits: TextEdit[]): void {
  collectEdit(
    lexed,
    edits,
    TS_NOINFER_UNKNOWN_RE,
    'no-ts-noinfer-unknown',
    false,
    () => 'unknown',
  )
  collectEdit(
    lexed,
    edits,
    TS_THIS_PARAM_UNIT_RE,
    'no-ts-this-parameter-type-unit',
    false,
    () => 'unknown',
  )
  collectEdit(
    lexed,
    edits,
    TS_OMIT_THIS_PARAM_UNIT_RE,
    'no-ts-omit-this-parameter-unit',
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    TS_AWAITED_PROMISE_UNKNOWN_RE,
    'no-ts-awaited-promise-unknown',
    false,
    () => 'unknown',
  )
  collectEdit(
    lexed,
    edits,
    TS_AWAITED_PROMISE_EMPTY_OBJ_RE,
    'no-ts-awaited-promise-empty-object',
    false,
    () => '{}',
  )
  collectEdit(
    lexed,
    edits,
    TS_EXCLUDE_DISJOINT_UNITS_RE,
    'no-ts-exclude-disjoint-units',
    false,
    m => m[1]!.split(',')[0]!.trim(),
  )
  collectEdit(
    lexed,
    edits,
    TS_EXTRACT_DISJOINT_UNITS_RE,
    'no-ts-extract-disjoint-units',
    false,
    () => 'never',
  )
}

export function collectPass52To56Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    BUF_FROM_EMPTY_ALLOC_RE,
    'no-buffer-from-empty-buffer-alloc',
    false,
    () => 'Buffer.alloc(0)',
  )
  collectEdit(
    lexed,
    edits,
    USP_EMPTY_TOSTRING_RE,
    'no-url-searchparams-empty-tostring',
    false,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    PATH_REL_EMPTY_EMPTY_RE,
    'no-path-relative-empty-empty',
    true,
    () => "''",
  )
  collectEdit(
    lexed,
    edits,
    CRC32_EMPTY_BUF_RE,
    'no-zlib-crc32-empty-buffer',
    false,
    () => '0',
  )
  collectPass54Edits(lexed, edits)
  collectPass55Edits(lexed, edits)
  collectPass57To61Edits(lexed, edits)
}
