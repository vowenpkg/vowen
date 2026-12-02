/**
 * @file Pass 19 (Loops 361–380) authored-source Code-is-Law invariants:
 *   TypedArray/ArrayBuffer/DataView bounds safety, String/Number/Math/Array
 *   allocation-free idioms, and RegExp flag correctness.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass19SourceInvariantRuleId =
  | 'no-typed-array-negative-length'
  | 'no-array-buffer-negative-size'
  | 'no-dataview-negative-offset'
  | 'no-typed-array-from-empty'
  | 'no-string-from-charcode-empty'
  | 'no-string-char-negative-index'
  | 'no-string-normalize-invalid-form'
  | 'no-string-pad-negative'
  | 'no-string-repeat-negative'
  | 'no-number-tostring-invalid-radix'
  | 'no-parseint-invalid-radix'
  | 'no-number-isinteger-literal'
  | 'no-math-identity-infinity-bound'
  | 'no-math-sign-double-call'
  | 'no-math-imul-one-noop'
  | 'no-array-flat-negative-depth'
  | 'no-array-tospliced-zero-noop'
  | 'no-array-with-negative-zero'
  | 'no-string-split-undefined'
  | 'no-new-regexp-duplicate-flags'

export interface Pass19SourceInvariantRule {
  readonly id: Pass19SourceInvariantRuleId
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

function defPass19Rule(
  id: Pass19SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass19SourceInvariantRule {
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

export const PASS19_SOURCE_INVARIANT_RULES: readonly Pass19SourceInvariantRule[] =
  [
    defPass19Rule(
      'no-typed-array-negative-length',
      'error-hygiene',
      /\bnew\s+(?:Uint8|Int8|Uint16|Int16|Uint32|Int32|Float32|Float64|BigInt64|BigUint64)Array\s*\(\s*-\d+\s*\)/u,
      'TypedArray constructor with a negative length throws `RangeError` at runtime.',
    ),
    defPass19Rule(
      'no-array-buffer-negative-size',
      'error-hygiene',
      /\bnew\s+(?:Shared)?ArrayBuffer\s*\(\s*-\d+\s*\)/u,
      '`ArrayBuffer`/`SharedArrayBuffer` with a negative byteLength throws `RangeError`.',
    ),
    defPass19Rule(
      'no-dataview-negative-offset',
      'error-hygiene',
      /\bnew\s+DataView\s*\([^,\n]+,\s*-\d+/u,
      '`new DataView()` with a negative byteOffset throws `RangeError`.',
    ),
    defPass19Rule(
      'no-typed-array-from-empty',
      'v8-perf',
      /\b(?:Uint8|Int32|Float64)Array\.from\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new Uint8Array(0)` (or matching TypedArray) directly instead of `*.from([])`.',
      'code',
      true,
    ),
    defPass19Rule(
      'no-string-from-charcode-empty',
      'v8-perf',
      /\bString\.from(?:CharCode|CodePoint)\s*\(\s*\)/u,
      "Use `''` directly instead of zero-argument `String.fromCharCode()`/`fromCodePoint()`.",
      'code',
      true,
    ),
    defPass19Rule(
      'no-string-char-negative-index',
      'error-hygiene',
      /\.(?:charAt|charCodeAt|codePointAt)\s*\(\s*-\d+\s*\)/u,
      '`.charAt`/`charCodeAt`/`codePointAt` do not accept negative indices; use `.at(-n)`.',
    ),
    defPass19Rule(
      'no-string-normalize-invalid-form',
      'error-hygiene',
      /\.normalize\s*\(\s*['"](?!NFC|NFD|NFKC|NFKD)[A-Za-z0-9_-]+['"]\s*\)/u,
      '`.normalize()` only accepts `NFC`, `NFD`, `NFKC`, or `NFKD`; other forms throw `RangeError`.',
      'code-with-strings',
    ),
    defPass19Rule(
      'no-string-pad-negative',
      'v8-perf',
      /\.pad(?:Start|End)\s*\(\s*-\d+/u,
      '`.padStart(-n)` / `.padEnd(-n)` with a negative target length is always a no-op.',
    ),
    defPass19Rule(
      'no-string-repeat-negative',
      'error-hygiene',
      /\.repeat\s*\(\s*-\d+/u,
      '`.repeat(-n)` with a negative count throws `RangeError` at runtime.',
    ),
    defPass19Rule(
      'no-number-tostring-invalid-radix',
      'error-hygiene',
      /\.toString\s*\(\s*(?:0|1|37|64|100)\s*\)/u,
      '`Number.prototype.toString(radix)` requires a radix between `2` and `36` (throws `RangeError`).',
    ),
    defPass19Rule(
      'no-parseint-invalid-radix',
      'error-hygiene',
      /\bNumber\.parseInt\s*\([^,\n]+,\s*(?:0|1|37|64)\s*\)/u,
      '`Number.parseInt()` radix must be between `2` and `36`.',
    ),
    defPass19Rule(
      'no-number-isinteger-literal',
      'v8-perf',
      /\bNumber\.is(?:Integer|SafeInteger)\s*\(\s*\d+\s*\)/u,
      '`Number.isInteger()` on an integer literal is statically constant.',
    ),
    defPass19Rule(
      'no-math-identity-infinity-bound',
      'v8-perf',
      /\bMath\.max\s*\(\s*-Infinity\s*,|\bMath\.min\s*\(\s*Infinity\s*,/u,
      'Remove identity `-Infinity` in `Math.max(-Infinity, x)` or `Infinity` in `Math.min(Infinity, x)`.',
    ),
    defPass19Rule(
      'no-math-sign-double-call',
      'v8-perf',
      /\bMath\.sign\s*\(\s*Math\.sign\s*\(/u,
      'Remove redundant nested `Math.sign(Math.sign(x))` call.',
      'code',
      true,
    ),
    defPass19Rule(
      'no-math-imul-one-noop',
      'v8-perf',
      /\bMath\.imul\s*\(\s*1\s*,/u,
      'Avoid `Math.imul(1, x)` no-op multiplication.',
    ),
    defPass19Rule(
      'no-array-flat-negative-depth',
      'v8-perf',
      /\.flat\s*\(\s*-\d+\s*\)/u,
      '`.flat(-n)` with a negative depth does not flatten and just copies the array.',
    ),
    defPass19Rule(
      'no-array-tospliced-zero-noop',
      'v8-perf',
      /\.toSpliced\s*\(\s*\d+\s*,\s*0\s*\)/u,
      '`.toSpliced(i, 0)` with no inserted elements is a redundant array clone; use `[...arr]`.',
    ),
    defPass19Rule(
      'no-array-with-negative-zero',
      'modern-node',
      /\.with\s*\(\s*-0\s*,/u,
      'Use index `0` instead of `-0` in `.with(-0, value)`.',
      'code',
      true,
    ),
    defPass19Rule(
      'no-string-split-undefined',
      'modern-node',
      /\.split\s*\(\s*undefined\s*\)/u,
      '`str.split(undefined)` always returns `[str]`.',
    ),
    defPass19Rule(
      'no-new-regexp-duplicate-flags',
      'error-hygiene',
      /\bnew\s+RegExp\s*\([^,\n]+,\s*['"][a-z]*([gimsuvy])[a-z]*\1[a-z]*['"]\s*\)/u,
      'Duplicate flags in `new RegExp(..., flags)` throw `SyntaxError` at runtime.',
      'code-with-strings',
    ),
  ] as const

export const PASS19_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass19SourceInvariantRuleId, string>
> = Object.freeze({
  'no-typed-array-negative-length':
    'Prevents runtime `RangeError` from negative TypedArray lengths',
  'no-array-buffer-negative-size':
    'Prevents runtime `RangeError` from negative ArrayBuffer byte sizes',
  'no-dataview-negative-offset':
    'Prevents runtime `RangeError` from negative DataView byte offsets',
  'no-typed-array-from-empty':
    'Replaces `TypedArray.from([])` call overhead with `new TypedArray(0)`',
  'no-string-from-charcode-empty':
    "Replaces zero-arg `String.fromCharCode()` with literal `''`",
  'no-string-char-negative-index':
    'Prevents out-of-range negative indices in `.charAt`/`.charCodeAt`/`.codePointAt`',
  'no-string-normalize-invalid-form':
    'Prevents runtime `RangeError` from invalid Unicode normalization forms',
  'no-string-pad-negative':
    'Eliminates no-op `.padStart(-n)` / `.padEnd(-n)` calls',
  'no-string-repeat-negative':
    'Prevents runtime `RangeError` from negative `.repeat(-n)` counts',
  'no-number-tostring-invalid-radix':
    'Prevents runtime `RangeError` from out-of-range `.toString(radix)` values',
  'no-parseint-invalid-radix':
    'Prevents `NaN` returns from invalid `Number.parseInt` radices',
  'no-number-isinteger-literal':
    'Removes constant `Number.isInteger()` checks on integer literals',
  'no-math-identity-infinity-bound':
    'Removes redundant `-Infinity`/`Infinity` identity bounds in `Math.max`/`Math.min`',
  'no-math-sign-double-call':
    'Removes redundant nested `Math.sign(Math.sign(x))` calls',
  'no-math-imul-one-noop': 'Eliminates no-op `Math.imul(1, x)` multiplications',
  'no-array-flat-negative-depth':
    'Eliminates misleading negative-depth `.flat(-n)` copies',
  'no-array-tospliced-zero-noop':
    'Eliminates no-op `.toSpliced(i, 0)` array copies',
  'no-array-with-negative-zero':
    'Normalizes `.with(-0, v)` index to explicit `0`',
  'no-string-split-undefined':
    'Catches no-op `str.split(undefined)` calls returning `[str]`',
  'no-new-regexp-duplicate-flags':
    'Prevents runtime `SyntaxError` from duplicate flags in `new RegExp()`',
})
