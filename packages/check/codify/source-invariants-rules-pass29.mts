/**
 * @file Pass 29 (Loops 561–580) authored-source Code-is-Law invariants:
 *   empty-array search/transform folding, idempotent Object lock deduplication,
 *   empty-string concat/indexOf elimination, Math constant folding, and literal
 *   `Number.isNaN` checks.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass29SourceInvariantRuleId =
  | 'no-array-flatmap-empty-literal'
  | 'no-array-findindex-empty-literal'
  | 'no-array-findlast-empty-literal'
  | 'no-array-findlastindex-empty-literal'
  | 'no-array-lastindexof-empty-literal'
  | 'no-array-tospliced-empty-no-insert'
  | 'no-object-freeze-double-call'
  | 'no-object-seal-double-call'
  | 'no-object-preventextensions-double-call'
  | 'no-string-concat-empty-arg'
  | 'no-string-indexof-empty-literal'
  | 'no-string-lastindexof-empty-literal'
  | 'no-math-cos-zero-literal'
  | 'no-math-cosh-zero-literal'
  | 'no-math-log1p-zero-literal'
  | 'no-math-expm1-zero-literal'
  | 'no-math-cbrt-zero-or-one'
  | 'no-math-sqrt-zero-or-one'
  | 'no-math-log2-log10-one-literal'
  | 'no-number-is-nan-literal'

export interface Pass29SourceInvariantRule {
  readonly id: Pass29SourceInvariantRuleId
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

function defPass29Rule(
  id: Pass29SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass29SourceInvariantRule {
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

export const PASS29_SOURCE_INVARIANT_RULES: readonly Pass29SourceInvariantRule[] =
  [
    defPass29Rule(
      'no-array-flatmap-empty-literal',
      'v8-perf',
      /\[\s*\]\.flatMap\s*\(/u,
      '`[].flatMap(...)` always returns `[]`.',
    ),
    defPass29Rule(
      'no-array-findindex-empty-literal',
      'v8-perf',
      /\[\s*\]\.findIndex\s*\([^)\n]*\)/u,
      '`[].findIndex(...)` always returns `-1`.',
    ),
    defPass29Rule(
      'no-array-findlast-empty-literal',
      'v8-perf',
      /\[\s*\]\.findLast\s*\([^)\n]*\)/u,
      '`[].findLast(...)` always returns `undefined`.',
    ),
    defPass29Rule(
      'no-array-findlastindex-empty-literal',
      'v8-perf',
      /\[\s*\]\.findLastIndex\s*\([^)\n]*\)/u,
      '`[].findLastIndex(...)` always returns `-1`.',
    ),
    defPass29Rule(
      'no-array-lastindexof-empty-literal',
      'v8-perf',
      /\[\s*\]\.lastIndexOf\s*\([^)\n]*\)/u,
      '`[].lastIndexOf(...)` always returns `-1`.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-array-tospliced-empty-no-insert',
      'v8-perf',
      /\[\s*\]\.toSpliced\s*\(\s*\d+\s*,\s*\d+\s*\)/u,
      '`[].toSpliced(start, deleteCount)` with no inserted elements always returns `[]`.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-object-freeze-double-call',
      'v8-perf',
      /\bObject\.freeze\s*\(\s*Object\.freeze\s*\(/u,
      'Remove redundant nested `Object.freeze(Object.freeze(x))` call.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-object-seal-double-call',
      'v8-perf',
      /\bObject\.seal\s*\(\s*Object\.seal\s*\(/u,
      'Remove redundant nested `Object.seal(Object.seal(x))` call.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-object-preventextensions-double-call',
      'v8-perf',
      /\bObject\.preventExtensions\s*\(\s*Object\.preventExtensions\s*\(/u,
      'Remove redundant nested `Object.preventExtensions(Object.preventExtensions(x))` call.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-string-concat-empty-arg',
      'v8-perf',
      /\.concat\s*\(\s*['"]['"]\s*\)/u,
      "Avoid no-op `.concat('')` call.",
      'code-with-strings',
    ),
    defPass29Rule(
      'no-string-indexof-empty-literal',
      'error-hygiene',
      /\.indexOf\s*\(\s*['"]['"]\s*\)/u,
      "`.indexOf('')` on a string always returns `0`.",
      'code-with-strings',
    ),
    defPass29Rule(
      'no-string-lastindexof-empty-literal',
      'error-hygiene',
      /\.lastIndexOf\s*\(\s*['"]['"]\s*\)/u,
      "`.lastIndexOf('')` on a string always returns `str.length`.",
      'code-with-strings',
    ),
    defPass29Rule(
      'no-math-cos-zero-literal',
      'v8-perf',
      /\bMath\.cos\s*\(\s*0\s*\)/u,
      '`Math.cos(0)` is always constant `1`.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-math-cosh-zero-literal',
      'v8-perf',
      /\bMath\.cosh\s*\(\s*0\s*\)/u,
      '`Math.cosh(0)` is always constant `1`.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-math-log1p-zero-literal',
      'v8-perf',
      /\bMath\.log1p\s*\(\s*0\s*\)/u,
      '`Math.log1p(0)` is always constant `0`.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-math-expm1-zero-literal',
      'v8-perf',
      /\bMath\.expm1\s*\(\s*0\s*\)/u,
      '`Math.expm1(0)` is always constant `0`.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-math-cbrt-zero-or-one',
      'v8-perf',
      /\bMath\.cbrt\s*\(\s*(?:0|1)\s*\)/u,
      '`Math.cbrt(0)` is `0` and `Math.cbrt(1)` is `1`; use the literal directly.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-math-sqrt-zero-or-one',
      'v8-perf',
      /\bMath\.sqrt\s*\(\s*(?:0|1)\s*\)/u,
      '`Math.sqrt(0)` is `0` and `Math.sqrt(1)` is `1`; use the literal directly.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-math-log2-log10-one-literal',
      'v8-perf',
      /\bMath\.(?:log2|log10)\s*\(\s*1\s*\)/u,
      '`Math.log2(1)` and `Math.log10(1)` are always constant `0`.',
      'code',
      true,
    ),
    defPass29Rule(
      'no-number-is-nan-literal',
      'v8-perf',
      /\bNumber\.isNaN\s*\(\s*(?:NaN|\d+)\s*\)/u,
      'Avoid constant `Number.isNaN(NaN)` (`true`) or `Number.isNaN(<digit>)` (`false`) calls.',
    ),
  ] as const

export const PASS29_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass29SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-flatmap-empty-literal':
    'Eliminates dead `[].flatMap(...)` allocations',
  'no-array-findindex-empty-literal':
    'Catches constant `-1` `[].findIndex(...)` calls',
  'no-array-findlast-empty-literal':
    'Catches constant `undefined` `[].findLast(...)` calls',
  'no-array-findlastindex-empty-literal':
    'Catches constant `-1` `[].findLastIndex(...)` calls',
  'no-array-lastindexof-empty-literal':
    'Replaces `[].lastIndexOf(...)` with constant `-1`',
  'no-array-tospliced-empty-no-insert':
    'Replaces `[].toSpliced(a, b)` with constant `[]`',
  'no-object-freeze-double-call':
    'Removes redundant nested `Object.freeze(Object.freeze(x))` calls',
  'no-object-seal-double-call':
    'Removes redundant nested `Object.seal(Object.seal(x))` calls',
  'no-object-preventextensions-double-call':
    'Removes redundant nested `Object.preventExtensions(...)` calls',
  'no-string-concat-empty-arg': "Removes no-op `.concat('')` calls",
  'no-string-indexof-empty-literal':
    "Catches tautological `.indexOf('')` calls that always return `0`",
  'no-string-lastindexof-empty-literal':
    "Catches tautological `.lastIndexOf('')` calls that always return length",
  'no-math-cos-zero-literal': 'Replaces constant `Math.cos(0)` with `1`',
  'no-math-cosh-zero-literal': 'Replaces constant `Math.cosh(0)` with `1`',
  'no-math-log1p-zero-literal': 'Replaces constant `Math.log1p(0)` with `0`',
  'no-math-expm1-zero-literal': 'Replaces constant `Math.expm1(0)` with `0`',
  'no-math-cbrt-zero-or-one':
    'Replaces constant `Math.cbrt(0|1)` with the literal value',
  'no-math-sqrt-zero-or-one':
    'Replaces constant `Math.sqrt(0|1)` with the literal value',
  'no-math-log2-log10-one-literal':
    'Replaces constant `Math.log2(1)` / `Math.log10(1)` with `0`',
  'no-number-is-nan-literal':
    'Eliminates constant `Number.isNaN(NaN)` and `Number.isNaN(<number>)` checks',
})
