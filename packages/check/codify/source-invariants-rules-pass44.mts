/**
 * @file Pass 44 (Loops 861–880) authored-source Code-is-Law invariants:
 *   extended TypedArray/ArrayBuffer/Buffer/Object/String empty-input &
 *   constant-folding rules, Math zero/negative-literal folding, and
 *   `Number.NaN` constant checks.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass44SourceInvariantRuleId =
  | 'no-extra-typed-array-of-empty'
  | 'no-extra-typed-array-from-empty'
  | 'no-arraybuffer-isview-literal'
  | 'no-math-hypot-empty-call'
  | 'no-array-tospliced-empty-call'
  | 'no-math-fround-zero-or-one'
  | 'no-math-abs-zero-literal'
  | 'no-math-abs-negative-literal'
  | 'no-array-tostring-empty-literal'
  | 'no-number-isfinite-number-nan'
  | 'no-number-isnan-number-nan'
  | 'no-object-isfrozen-primitive-literal'
  | 'no-object-isextensible-primitive-literal'
  | 'no-object-keys-null-proto-empty'
  | 'no-string-substring-empty-receiver'
  | 'no-array-tolocalestring-empty-literal'
  | 'no-string-normalize-empty-receiver'
  | 'no-string-localecompare-self-ident'
  | 'no-typed-array-empty-ctor-subarray'
  | 'no-buffer-alloc-zero-method-noop'

export interface Pass44SourceInvariantRule {
  readonly id: Pass44SourceInvariantRuleId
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

function defPass44Rule(
  id: Pass44SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass44SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: false,
    allowCommentInside: false,
    allowStringStart,
    autoFixable,
    fileFilter: undefined,
  }
}

export const PASS44_SOURCE_INVARIANT_RULES: readonly Pass44SourceInvariantRule[] =
  [
    defPass44Rule(
      'no-extra-typed-array-of-empty',
      'v8-perf',
      /\b(?:Float32|Int8|Int16|Uint16|Uint32|BigInt64|BigUint64)Array\.of\s*\(\s*\)/u,
      'Use `new <Typed>Array(0)` instead of empty `<Typed>Array.of()`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-extra-typed-array-from-empty',
      'v8-perf',
      /\b(?:Float32|Int8|Int16|Uint16|Uint32|BigInt64|BigUint64)Array\.from\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new <Typed>Array(0)` instead of allocating `[]` in `<Typed>Array.from([])`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-arraybuffer-isview-literal',
      'v8-perf',
      /\bArrayBuffer\.isView\s*\(\s*(?:null|undefined|\d+|true|false|['"][^'"\n]*['"])\s*\)/u,
      '`ArrayBuffer.isView()` on a primitive literal always returns `false`.',
      'code-with-strings',
    ),
    defPass44Rule(
      'no-math-hypot-empty-call',
      'v8-perf',
      /\bMath\.hypot\s*\(\s*\)/u,
      '`Math.hypot()` with no arguments always returns `0`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-array-tospliced-empty-call',
      'v8-perf',
      /\[\s*\]\.toSpliced\s*\(\s*\)/u,
      '`[].toSpliced()` always returns `[]`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-math-fround-zero-or-one',
      'v8-perf',
      /\bMath\.fround\s*\(\s*(?:0|1)\s*\)/u,
      '`Math.fround(0)` is `0` and `Math.fround(1)` is `1`; use the literal directly.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-math-abs-zero-literal',
      'v8-perf',
      /\bMath\.abs\s*\(\s*-?0\s*\)/u,
      '`Math.abs(0)` / `Math.abs(-0)` is always constant `0`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-math-abs-negative-literal',
      'v8-perf',
      /\bMath\.abs\s*\(\s*-[1-9]\d*(?:\.\d+)?\s*\)/u,
      'Replace constant `Math.abs(-n)` with positive literal `n`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-array-tostring-empty-literal',
      'v8-perf',
      /\[\s*\]\.toString\s*\(\s*\)/u,
      "`[].toString()` always returns `''`.",
      'code',
      true,
    ),
    defPass44Rule(
      'no-number-isfinite-number-nan',
      'v8-perf',
      /\bNumber\.isFinite\s*\(\s*Number\.NaN\s*\)/u,
      '`Number.isFinite(Number.NaN)` always returns `false`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-number-isnan-number-nan',
      'v8-perf',
      /\bNumber\.isNaN\s*\(\s*Number\.NaN\s*\)/u,
      '`Number.isNaN(Number.NaN)` always returns `true`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-object-isfrozen-primitive-literal',
      'v8-perf',
      /\bObject\.is(?:Frozen|Sealed)\s*\(\s*(?:null|undefined|\d+|true|false|['"][^'"\n]*['"])\s*\)/u,
      '`Object.isFrozen`/`isSealed` on a primitive literal always returns `true`.',
      'code-with-strings',
    ),
    defPass44Rule(
      'no-object-isextensible-primitive-literal',
      'v8-perf',
      /\bObject\.isExtensible\s*\(\s*(?:null|undefined|\d+|true|false|['"][^'"\n]*['"])\s*\)/u,
      '`Object.isExtensible()` on a primitive literal always returns `false`.',
      'code-with-strings',
    ),
    defPass44Rule(
      'no-object-keys-null-proto-empty',
      'v8-perf',
      /\bObject\.(?:keys|values|entries)\s*\(\s*\{\s*__proto__\s*:\s*null\s*\}\s*\)/u,
      '`Object.keys/values/entries({ __proto__: null })` always returns `[]`.',
      'code',
      true,
    ),
    defPass44Rule(
      'no-string-substring-empty-receiver',
      'v8-perf',
      /['"]['"]\.substring\s*\(/u,
      "`''.substring(...)` always returns `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass44Rule(
      'no-array-tolocalestring-empty-literal',
      'v8-perf',
      /\[\s*\]\.toLocaleString\s*\(\s*\)/u,
      "`[].toLocaleString()` always returns `''`.",
      'code',
      true,
    ),
    defPass44Rule(
      'no-string-normalize-empty-receiver',
      'v8-perf',
      /['"]['"]\.normalize\s*\(/u,
      "`''.normalize(...)` always returns `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass44Rule(
      'no-string-localecompare-self-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\.localeCompare\s*\(\s*\1\s*\)/u,
      '`s.localeCompare(s)` comparing a string with itself always returns `0`.',
    ),
    defPass44Rule(
      'no-typed-array-empty-ctor-subarray',
      'v8-perf',
      /\bnew\s+(?:Uint8|Int32|Float64)Array\s*\(\s*0\s*\)\.subarray\s*\(/u,
      'Slicing a freshly constructed empty `new TypedArray(0).subarray(...)` always yields empty.',
    ),
    defPass44Rule(
      'no-buffer-alloc-zero-method-noop',
      'v8-perf',
      /\bBuffer\.alloc\s*\(\s*0\s*\)\.(?:subarray|slice|toString)\s*\(/u,
      'Calling `.subarray()`/`.slice()`/`.toString()` on `Buffer.alloc(0)` is a constant empty no-op.',
    ),
  ] as const

export const PASS44_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass44SourceInvariantRuleId, string>
> = Object.freeze({
  'no-extra-typed-array-of-empty':
    'Uses direct `new <Typed>Array(0)` instead of `<Typed>Array.of()`',
  'no-extra-typed-array-from-empty':
    'Eliminates throwaway `[]` in `<Typed>Array.from([])`',
  'no-arraybuffer-isview-literal':
    'Eliminates constant-false `ArrayBuffer.isView(<literal>)` checks',
  'no-math-hypot-empty-call': 'Replaces constant `Math.hypot()` with `0`',
  'no-array-tospliced-empty-call': 'Replaces `[].toSpliced()` with `[]`',
  'no-math-fround-zero-or-one':
    'Replaces constant `Math.fround(0|1)` with the literal value',
  'no-math-abs-zero-literal': 'Replaces constant `Math.abs(0|-0)` with `0`',
  'no-math-abs-negative-literal':
    'Replaces constant `Math.abs(-n)` with positive literal `n`',
  'no-array-tostring-empty-literal': "Replaces `[].toString()` with `''`",
  'no-number-isfinite-number-nan':
    'Replaces constant `Number.isFinite(Number.NaN)` with `false`',
  'no-number-isnan-number-nan':
    'Replaces constant `Number.isNaN(Number.NaN)` with `true`',
  'no-object-isfrozen-primitive-literal':
    'Eliminates constant-true `Object.isFrozen`/`isSealed` on primitives',
  'no-object-isextensible-primitive-literal':
    'Eliminates constant-false `Object.isExtensible` on primitives',
  'no-object-keys-null-proto-empty':
    'Replaces `Object.keys/values/entries({ __proto__: null })` with `[]`',
  'no-string-substring-empty-receiver':
    "Eliminates no-op `''.substring(...)` calls",
  'no-array-tolocalestring-empty-literal':
    "Replaces `[].toLocaleString()` with `''`",
  'no-string-normalize-empty-receiver':
    "Eliminates no-op `''.normalize(...)` calls",
  'no-string-localecompare-self-ident':
    'Catches tautological `s.localeCompare(s)` self-comparisons',
  'no-typed-array-empty-ctor-subarray':
    'Eliminates dead `new TypedArray(0).subarray(...)` calls',
  'no-buffer-alloc-zero-method-noop':
    'Eliminates constant empty calls on `Buffer.alloc(0)`',
})
