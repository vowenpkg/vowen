/**
 * @file Pass 34 (Loops 661–680) authored-source Code-is-Law invariants:
 *   empty Array/TypedArray/Set/Map/Object allocation elimination, inverse-trig
 *   & hyperbolic Math constant folding, single-arg `Math.min`/`max`, BigInt
 *   and `Number.isFinite` literal cleanup, and empty-string repeat/pad no-ops.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass34SourceInvariantRuleId =
  | 'no-array-of-empty-call'
  | 'no-array-from-empty-string'
  | 'no-typed-array-of-empty'
  | 'no-new-set-size-empty'
  | 'no-new-map-size-empty'
  | 'no-object-hasown-empty-literal'
  | 'no-math-acos-one-literal'
  | 'no-math-acosh-one-literal'
  | 'no-math-atan2-zero-one'
  | 'no-math-imul-zero-arg'
  | 'no-math-log-one-literal'
  | 'no-math-asinh-zero-literal'
  | 'no-math-atanh-zero-literal'
  | 'no-math-acos-asin-out-of-range'
  | 'no-math-min-single-arg'
  | 'no-math-max-single-arg'
  | 'no-number-isfinite-literal'
  | 'no-bigint-of-bigint-literal'
  | 'no-string-repeat-empty-receiver'
  | 'no-string-pad-empty-fill'

export interface Pass34SourceInvariantRule {
  readonly id: Pass34SourceInvariantRuleId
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

function defPass34Rule(
  id: Pass34SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass34SourceInvariantRule {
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

export const PASS34_SOURCE_INVARIANT_RULES: readonly Pass34SourceInvariantRule[] =
  [
    defPass34Rule(
      'no-array-of-empty-call',
      'v8-perf',
      /\bArray\.of\s*\(\s*\)/u,
      'Use `[]` instead of `Array.of()`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-array-from-empty-string',
      'v8-perf',
      /\bArray\.from\s*\(\s*['"]['"]\s*\)/u,
      "Use `[]` instead of `Array.from('')`.",
      'code-with-strings',
      true,
    ),
    defPass34Rule(
      'no-typed-array-of-empty',
      'v8-perf',
      /\b(?:Uint8|Int32|Float64)Array\.of\s*\(\s*\)/u,
      'Use `new Uint8Array(0)` / `new Int32Array(0)` / `new Float64Array(0)` instead of `.of()`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-new-set-size-empty',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*\)\.size\b/u,
      '`new Set().size` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-new-map-size-empty',
      'v8-perf',
      /\bnew\s+Map\s*\(\s*\)\.size\b/u,
      '`new Map().size` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-object-hasown-empty-literal',
      'v8-perf',
      /\bObject\.hasOwn\s*\(\s*\{\s*\}\s*,/u,
      '`Object.hasOwn({}, key)` always returns `false`.',
    ),
    defPass34Rule(
      'no-math-acos-one-literal',
      'v8-perf',
      /\bMath\.acos\s*\(\s*1\s*\)/u,
      '`Math.acos(1)` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-math-acosh-one-literal',
      'v8-perf',
      /\bMath\.acosh\s*\(\s*1\s*\)/u,
      '`Math.acosh(1)` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-math-atan2-zero-one',
      'v8-perf',
      /\bMath\.atan2\s*\(\s*0\s*,\s*1\s*\)/u,
      '`Math.atan2(0, 1)` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-math-imul-zero-arg',
      'v8-perf',
      /\bMath\.imul\s*\(\s*(?:0\s*,[^)\n]+|[^,\n]+,\s*0\s*)\)/u,
      '`Math.imul(x, 0)` and `Math.imul(0, x)` always return `0`.',
    ),
    defPass34Rule(
      'no-math-log-one-literal',
      'v8-perf',
      /\bMath\.log\s*\(\s*1\s*\)/u,
      '`Math.log(1)` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-math-asinh-zero-literal',
      'v8-perf',
      /\bMath\.asinh\s*\(\s*0\s*\)/u,
      '`Math.asinh(0)` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-math-atanh-zero-literal',
      'v8-perf',
      /\bMath\.atanh\s*\(\s*0\s*\)/u,
      '`Math.atanh(0)` is always constant `0`.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-math-acos-asin-out-of-range',
      'error-hygiene',
      /\bMath\.a(?:cos|sin)\s*\(\s*(?:[2-9]\d*|-[2-9]\d*)\s*\)/u,
      '`Math.acos`/`Math.asin` outside `[-1, 1]` always returns `NaN`.',
    ),
    defPass34Rule(
      'no-math-min-single-arg',
      'v8-perf',
      /\bMath\.min\s*\(\s*(?!\.\.\.)[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\)/u,
      'Single-argument `Math.min(x)` is a redundant call; use `x` directly.',
    ),
    defPass34Rule(
      'no-math-max-single-arg',
      'v8-perf',
      /\bMath\.max\s*\(\s*(?!\.\.\.)[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\)/u,
      'Single-argument `Math.max(x)` is a redundant call; use `x` directly.',
    ),
    defPass34Rule(
      'no-number-isfinite-literal',
      'v8-perf',
      /\bNumber\.isFinite\s*\(\s*(?:Infinity|-Infinity|NaN|\d+)\s*\)/u,
      'Avoid constant `Number.isFinite()` checks on literal numbers, `NaN`, or `Infinity`.',
    ),
    defPass34Rule(
      'no-bigint-of-bigint-literal',
      'v8-perf',
      /\bBigInt\s*\(\s*\d+n\s*\)/u,
      'Remove redundant `BigInt(0n)` wrapper around a BigInt literal.',
      'code',
      true,
    ),
    defPass34Rule(
      'no-string-repeat-empty-receiver',
      'v8-perf',
      /['"]['"]\.repeat\s*\(/u,
      "`''.repeat(n)` always returns `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass34Rule(
      'no-string-pad-empty-fill',
      'v8-perf',
      /\.(?:padStart|padEnd)\s*\([^,\n]+,\s*['"]['"]\s*\)/u,
      "Passing empty fillString `''` to `.padStart()`/`.padEnd()` is always a no-op.",
      'code-with-strings',
    ),
  ] as const

export const PASS34_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass34SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-of-empty-call': 'Replaces `Array.of()` with literal `[]`',
  'no-array-from-empty-string': "Replaces `Array.from('')` with literal `[]`",
  'no-typed-array-of-empty':
    'Uses direct `new TypedArray(0)` instead of `TypedArray.of()`',
  'no-new-set-size-empty': 'Replaces constant `new Set().size` with `0`',
  'no-new-map-size-empty': 'Replaces constant `new Map().size` with `0`',
  'no-object-hasown-empty-literal':
    'Catches constant-false `Object.hasOwn({}, k)` calls',
  'no-math-acos-one-literal': 'Replaces constant `Math.acos(1)` with `0`',
  'no-math-acosh-one-literal': 'Replaces constant `Math.acosh(1)` with `0`',
  'no-math-atan2-zero-one': 'Replaces constant `Math.atan2(0, 1)` with `0`',
  'no-math-imul-zero-arg': 'Catches constant-zero `Math.imul(x, 0)` calls',
  'no-math-log-one-literal': 'Replaces constant `Math.log(1)` with `0`',
  'no-math-asinh-zero-literal': 'Replaces constant `Math.asinh(0)` with `0`',
  'no-math-atanh-zero-literal': 'Replaces constant `Math.atanh(0)` with `0`',
  'no-math-acos-asin-out-of-range':
    'Catches guaranteed-NaN `Math.acos`/`Math.asin` out-of-range literals',
  'no-math-min-single-arg':
    'Removes redundant single-argument `Math.min(x)` calls',
  'no-math-max-single-arg':
    'Removes redundant single-argument `Math.max(x)` calls',
  'no-number-isfinite-literal':
    'Eliminates constant `Number.isFinite()` checks on literals',
  'no-bigint-of-bigint-literal':
    'Removes redundant `BigInt(0n)` calls on BigInt literals',
  'no-string-repeat-empty-receiver':
    "Eliminates no-op `''.repeat(n)` calls on empty string literals",
  'no-string-pad-empty-fill':
    "Removes no-op `.padStart(n, '')` / `.padEnd(n, '')` calls",
})
