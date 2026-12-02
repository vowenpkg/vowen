/**
 * @file Pass 54 (Loops 1,061–1,080) authored-source Code-is-Law invariants:
 *   ES2025 `Float16Array`, `Math.f16round`/`sumPrecise`, `Uint8Array`
 *   Base64/Hex empty conversions, empty collection `.size`/`.byteLength`/lookup
 *   elimination, `Math.random()` out-of-range checks, and
 *   `Atomics.isLockFree(0)`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass54SourceInvariantRuleId =
  | 'no-float16-array-of-empty'
  | 'no-float16-array-from-empty'
  | 'no-math-f16round-zero-or-one'
  | 'no-uint8array-from-base64-empty'
  | 'no-uint8array-from-hex-empty'
  | 'no-uint8array-empty-tobase64'
  | 'no-uint8array-empty-tohex'
  | 'no-uint8array-set-from-base64-empty'
  | 'no-uint8array-set-from-hex-empty'
  | 'no-new-urlsearchparams-empty-size'
  | 'no-new-arraybuffer-zero-bytelength'
  | 'no-new-uint8array-zero-bytelength'
  | 'no-new-dataview-empty-bytelength'
  | 'no-new-headers-empty-lookup'
  | 'no-new-formdata-empty-lookup'
  | 'no-math-random-out-of-range-cmp'
  | 'no-math-sumprecise-empty-array'
  | 'no-uint8array-from-empty-set'
  | 'no-new-set-empty-string'
  | 'no-atomics-islockfree-zero'

export interface Pass54SourceInvariantRule {
  readonly id: Pass54SourceInvariantRuleId
  readonly category: SourceInvariantCategory
  readonly pattern: RegExp
  readonly message: string
  readonly target: SourceInvariantTarget
  readonly matchComments: boolean
  readonly allowCommentInside: boolean
  readonly allowStringStart: boolean
  readonly autoFixable: boolean
  readonly fileFilter: ((relPath: string) => boolean) | undefined
}

function defPass54Rule(
  id: Pass54SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass54SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: false,
    allowCommentInside: false,
    allowStringStart: false,
    autoFixable,
    fileFilter: undefined,
  }
}

export const PASS54_SOURCE_INVARIANT_RULES: readonly Pass54SourceInvariantRule[] =
  [
    defPass54Rule(
      'no-float16-array-of-empty',
      'v8-perf',
      /\bFloat16Array\.of\s*\(\s*\)/u,
      'Use `new Float16Array(0)` instead of `Float16Array.of()`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-float16-array-from-empty',
      'v8-perf',
      /\bFloat16Array\.from\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new Float16Array(0)` instead of `Float16Array.from([])`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-math-f16round-zero-or-one',
      'v8-perf',
      /\bMath\.f16round\s*\(\s*(?:0|1)\s*\)/u,
      '`Math.f16round(0)` / `Math.f16round(1)` are constant `0` / `1`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-uint8array-from-base64-empty',
      'v8-perf',
      /\bUint8Array\.fromBase64\s*\(\s*['"]['"]\s*\)/u,
      "Use `new Uint8Array(0)` instead of `Uint8Array.fromBase64('')`.",
      'code-with-strings',
      true,
    ),
    defPass54Rule(
      'no-uint8array-from-hex-empty',
      'v8-perf',
      /\bUint8Array\.fromHex\s*\(\s*['"]['"]\s*\)/u,
      "Use `new Uint8Array(0)` instead of `Uint8Array.fromHex('')`.",
      'code-with-strings',
      true,
    ),
    defPass54Rule(
      'no-uint8array-empty-tobase64',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.toBase64\s*\(\s*\)/u,
      "`new Uint8Array(0).toBase64()` always returns `''`.",
      'code',
      true,
    ),
    defPass54Rule(
      'no-uint8array-empty-tohex',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.toHex\s*\(\s*\)/u,
      "`new Uint8Array(0).toHex()` always returns `''`.",
      'code',
      true,
    ),
    defPass54Rule(
      'no-uint8array-set-from-base64-empty',
      'v8-perf',
      /\.setFromBase64\s*\(\s*['"]['"]\s*\)/u,
      "`.setFromBase64('')` always reads and writes `0` bytes.",
      'code-with-strings',
    ),
    defPass54Rule(
      'no-uint8array-set-from-hex-empty',
      'v8-perf',
      /\.setFromHex\s*\(\s*['"]['"]\s*\)/u,
      "`.setFromHex('')` always reads and writes `0` bytes.",
      'code-with-strings',
    ),
    defPass54Rule(
      'no-new-urlsearchparams-empty-size',
      'v8-perf',
      /\bnew\s+URLSearchParams\s*\(\s*\)\.size\b/u,
      '`new URLSearchParams().size` is always constant `0`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-new-arraybuffer-zero-bytelength',
      'v8-perf',
      /\bnew\s+ArrayBuffer\s*\(\s*0\s*\)\.byteLength\b/u,
      '`new ArrayBuffer(0).byteLength` is always constant `0`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-new-uint8array-zero-bytelength',
      'v8-perf',
      /\bnew\s+Uint8Array\s*\(\s*0\s*\)\.byteLength\b/u,
      '`new Uint8Array(0).byteLength` is always constant `0`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-new-dataview-empty-bytelength',
      'v8-perf',
      /\bnew\s+DataView\s*\(\s*new\s+ArrayBuffer\s*\(\s*0\s*\)\s*\)\.byteLength\b/u,
      '`new DataView(new ArrayBuffer(0)).byteLength` is always constant `0`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-new-headers-empty-lookup',
      'v8-perf',
      /\bnew\s+Headers\s*\(\s*\)\.(?:get|has)\s*\(/u,
      'Querying a freshly allocated empty `new Headers()` always misses.',
    ),
    defPass54Rule(
      'no-new-formdata-empty-lookup',
      'v8-perf',
      /\bnew\s+FormData\s*\(\s*\)\.(?:get|has|getAll)\s*\(/u,
      'Querying a freshly allocated empty `new FormData()` always misses.',
    ),
    defPass54Rule(
      'no-math-random-out-of-range-cmp',
      'error-hygiene',
      /\bMath\.random\s*\(\s*\)\s*(?:<\s*0(?![.\d])|>=\s*1(?![.\d])|>\s*1(?![.\d]))/u,
      '`Math.random()` returns values in `[0, 1)`; comparing `< 0` or `>= 1` is always `false`.',
    ),
    defPass54Rule(
      'no-math-sumprecise-empty-array',
      'v8-perf',
      /\bMath\.sumPrecise\s*\(\s*\[\s*\]\s*\)/u,
      'Avoid dead `Math.sumPrecise([])` on an empty array literal.',
    ),
    defPass54Rule(
      'no-uint8array-from-empty-set',
      'v8-perf',
      /\bUint8Array\.from\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      'Use `new Uint8Array(0)` instead of `Uint8Array.from(new Set())`.',
      'code',
      true,
    ),
    defPass54Rule(
      'no-new-set-empty-string',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*['"]['"]\s*\)/u,
      "Use `new Set()` instead of `new Set('')`.",
      'code-with-strings',
      true,
    ),
    defPass54Rule(
      'no-atomics-islockfree-zero',
      'v8-perf',
      /\bAtomics\.isLockFree\s*\(\s*0\s*\)/u,
      '`Atomics.isLockFree(0)` always returns `false`.',
      'code',
      true,
    ),
  ] as const

export const PASS54_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass54SourceInvariantRuleId, string>
> = Object.freeze({
  'no-float16-array-of-empty':
    'Replaces `Float16Array.of()` with `new Float16Array(0)`',
  'no-float16-array-from-empty':
    'Replaces `Float16Array.from([])` with `new Float16Array(0)`',
  'no-math-f16round-zero-or-one':
    'Folds constant `Math.f16round(0|1)` to literal `0`/`1`',
  'no-uint8array-from-base64-empty':
    "Replaces `Uint8Array.fromBase64('')` with `new Uint8Array(0)`",
  'no-uint8array-from-hex-empty':
    "Replaces `Uint8Array.fromHex('')` with `new Uint8Array(0)`",
  'no-uint8array-empty-tobase64':
    "Replaces constant `new Uint8Array(0).toBase64()` with `''`",
  'no-uint8array-empty-tohex':
    "Replaces constant `new Uint8Array(0).toHex()` with `''`",
  'no-uint8array-set-from-base64-empty':
    "Eliminates no-op `.setFromBase64('')` calls",
  'no-uint8array-set-from-hex-empty':
    "Eliminates no-op `.setFromHex('')` calls",
  'no-new-urlsearchparams-empty-size':
    'Replaces constant `new URLSearchParams().size` with `0`',
  'no-new-arraybuffer-zero-bytelength':
    'Replaces constant `new ArrayBuffer(0).byteLength` with `0`',
  'no-new-uint8array-zero-bytelength':
    'Replaces constant `new Uint8Array(0).byteLength` with `0`',
  'no-new-dataview-empty-bytelength':
    'Replaces constant `new DataView(new ArrayBuffer(0)).byteLength` with `0`',
  'no-new-headers-empty-lookup':
    'Eliminates guaranteed-miss lookups on empty `new Headers()`',
  'no-new-formdata-empty-lookup':
    'Eliminates guaranteed-miss lookups on empty `new FormData()`',
  'no-math-random-out-of-range-cmp':
    'Catches impossible `Math.random() < 0` / `>= 1` range checks',
  'no-math-sumprecise-empty-array':
    'Eliminates dead `Math.sumPrecise([])` calls',
  'no-uint8array-from-empty-set':
    'Replaces `Uint8Array.from(new Set())` with `new Uint8Array(0)`',
  'no-new-set-empty-string': "Replaces `new Set('')` with `new Set()`",
  'no-atomics-islockfree-zero':
    'Replaces constant `Atomics.isLockFree(0)` with `false`',
})
