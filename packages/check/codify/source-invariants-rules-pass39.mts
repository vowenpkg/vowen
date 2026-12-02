/**
 * @file Pass 39 (Loops 761–780) authored-source Code-is-Law invariants:
 *   empty-string/empty-object/empty-array/TypedArray/URLSearchParams folding,
 *   Reflect/Object descriptor elimination, Number/Math constant folding, and
 *   nested primitive coercion removal.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass39SourceInvariantRuleId =
  | 'no-string-starts-ends-empty-receiver'
  | 'no-string-indexof-empty-receiver'
  | 'no-string-codepointat-empty-receiver'
  | 'no-string-replace-empty-receiver'
  | 'no-reflect-ownkeys-empty-object'
  | 'no-reflect-has-empty-object'
  | 'no-number-parseint-empty-string'
  | 'no-number-parsefloat-empty-string'
  | 'no-number-isinteger-nonfinite-literal'
  | 'no-math-clz32-one-or-neg-one'
  | 'no-math-log2-two-literal'
  | 'no-math-log10-ten-literal'
  | 'no-math-sign-literal'
  | 'no-math-cbrt-neg-one'
  | 'no-array-reduceright-empty-literal'
  | 'no-object-getownpropertydescriptors-empty'
  | 'no-array-iterators-empty-literal'
  | 'no-typed-array-from-empty-string'
  | 'no-new-urlsearchparams-empty-array'
  | 'no-double-primitive-coercion-call'

export interface Pass39SourceInvariantRule {
  readonly id: Pass39SourceInvariantRuleId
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

function defPass39Rule(
  id: Pass39SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass39SourceInvariantRule {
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

export const PASS39_SOURCE_INVARIANT_RULES: readonly Pass39SourceInvariantRule[] =
  [
    defPass39Rule(
      'no-string-starts-ends-empty-receiver',
      'v8-perf',
      /['"]['"]\.(?:startsWith|endsWith|includes)\s*\(/u,
      "Avoid calling `.startsWith()`/`.endsWith()`/`.includes()` on constant empty `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass39Rule(
      'no-string-indexof-empty-receiver',
      'v8-perf',
      /['"]['"]\.(?:indexOf|lastIndexOf)\s*\(/u,
      "Avoid searching constant empty string `''` with `.indexOf()`/`.lastIndexOf()`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass39Rule(
      'no-string-codepointat-empty-receiver',
      'v8-perf',
      /['"]['"]\.(?:codePointAt|at)\s*\(/u,
      "`''.codePointAt(...)` and `''.at(...)` always return `undefined`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass39Rule(
      'no-string-replace-empty-receiver',
      'v8-perf',
      /['"]['"]\.replace(?:All)?\s*\(/u,
      "Avoid calling `.replace()`/`.replaceAll()` on constant empty literal `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass39Rule(
      'no-reflect-ownkeys-empty-object',
      'v8-perf',
      /\bReflect\.ownKeys\s*\(\s*\{\s*\}\s*\)/u,
      '`Reflect.ownKeys({})` always returns `[]`.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-reflect-has-empty-object',
      'v8-perf',
      /\bReflect\.has\s*\(\s*\{\s*\}\s*,/u,
      'Avoid `Reflect.has({}, key)` on a freshly created empty object literal.',
    ),
    defPass39Rule(
      'no-number-parseint-empty-string',
      'error-hygiene',
      /\bNumber\.parseInt\s*\(\s*['"]['"]\s*(?:,\s*\d+\s*)?\)/u,
      "`Number.parseInt('')` always returns `NaN`.",
      'code-with-strings',
    ),
    defPass39Rule(
      'no-number-parsefloat-empty-string',
      'error-hygiene',
      /\bNumber\.parseFloat\s*\(\s*['"]['"]\s*\)/u,
      "`Number.parseFloat('')` always returns `NaN`.",
      'code-with-strings',
    ),
    defPass39Rule(
      'no-number-isinteger-nonfinite-literal',
      'v8-perf',
      /\bNumber\.(?:isInteger|isSafeInteger)\s*\(\s*(?:Infinity|-Infinity|NaN)\s*\)/u,
      '`Number.isInteger`/`isSafeInteger` on `Infinity` or `NaN` always returns `false`.',
    ),
    defPass39Rule(
      'no-math-clz32-one-or-neg-one',
      'v8-perf',
      /\bMath\.clz32\s*\(\s*(?:1|-1)\s*\)/u,
      '`Math.clz32(1)` is `31` and `Math.clz32(-1)` is `0`; use the constant directly.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-math-log2-two-literal',
      'v8-perf',
      /\bMath\.log2\s*\(\s*2\s*\)/u,
      '`Math.log2(2)` is always constant `1`.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-math-log10-ten-literal',
      'v8-perf',
      /\bMath\.log10\s*\(\s*10\s*\)/u,
      '`Math.log10(10)` is always constant `1`.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-math-sign-literal',
      'v8-perf',
      /\bMath\.sign\s*\(\s*(?:0|1|-1)\s*\)/u,
      '`Math.sign(0|1|-1)` evaluates directly to the literal argument.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-math-cbrt-neg-one',
      'v8-perf',
      /\bMath\.cbrt\s*\(\s*-1\s*\)/u,
      '`Math.cbrt(-1)` is always constant `-1`.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-array-reduceright-empty-literal',
      'v8-perf',
      /\[\s*\]\.reduceRight\s*\(/u,
      'Avoid calling `.reduceRight()` on a constant empty `[]` array literal.',
    ),
    defPass39Rule(
      'no-object-getownpropertydescriptors-empty',
      'v8-perf',
      /\bObject\.getOwnPropertyDescriptors\s*\(\s*\{\s*\}\s*\)/u,
      '`Object.getOwnPropertyDescriptors({})` always returns `{}`.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-array-iterators-empty-literal',
      'v8-perf',
      /\[\s*\]\.(?:entries|keys|values)\s*\(\s*\)/u,
      'Avoid allocating a dead empty iterator via `[].entries()`/`.keys()`/`.values()`.',
    ),
    defPass39Rule(
      'no-typed-array-from-empty-string',
      'v8-perf',
      /\b(?:Uint8|Int32|Float64)Array\.from\s*\(\s*['"]['"]\s*\)/u,
      "Use `new Uint8Array(0)` / `new Int32Array(0)` / `new Float64Array(0)` instead of `.from('')`.",
      'code-with-strings',
      true,
    ),
    defPass39Rule(
      'no-new-urlsearchparams-empty-array',
      'v8-perf',
      /\bnew\s+URLSearchParams\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new URLSearchParams()` instead of allocating a throwaway `[]`.',
      'code',
      true,
    ),
    defPass39Rule(
      'no-double-primitive-coercion-call',
      'v8-perf',
      /\b(Boolean|String|Number)\s*\(\s*\1\s*\(/u,
      'Remove redundant nested `Boolean(Boolean(x))`, `String(String(x))`, or `Number(Number(x))`.',
      'code',
      true,
    ),
  ] as const

export const PASS39_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass39SourceInvariantRuleId, string>
> = Object.freeze({
  'no-string-starts-ends-empty-receiver':
    "Eliminates trivial prefix/suffix/substring checks on `''`",
  'no-string-indexof-empty-receiver':
    "Eliminates trivial `.indexOf()`/`.lastIndexOf()` calls on `''`",
  'no-string-codepointat-empty-receiver':
    "Eliminates constant-undefined `''.codePointAt()` / `''.at()` calls",
  'no-string-replace-empty-receiver':
    "Eliminates trivial `.replace()`/`.replaceAll()` calls on `''`",
  'no-reflect-ownkeys-empty-object':
    'Replaces constant `Reflect.ownKeys({})` with `[]`',
  'no-reflect-has-empty-object':
    'Catches trivial `Reflect.has({}, key)` calls on empty objects',
  'no-number-parseint-empty-string':
    "Prevents guaranteed `NaN` from `Number.parseInt('')`",
  'no-number-parsefloat-empty-string':
    "Prevents guaranteed `NaN` from `Number.parseFloat('')`",
  'no-number-isinteger-nonfinite-literal':
    'Eliminates constant-false `Number.isInteger(NaN|Infinity)` checks',
  'no-math-clz32-one-or-neg-one':
    'Replaces constant `Math.clz32(1|-1)` with `31` / `0`',
  'no-math-log2-two-literal': 'Replaces constant `Math.log2(2)` with `1`',
  'no-math-log10-ten-literal': 'Replaces constant `Math.log10(10)` with `1`',
  'no-math-sign-literal': 'Replaces constant `Math.sign(0|1|-1)` with literal',
  'no-math-cbrt-neg-one': 'Replaces constant `Math.cbrt(-1)` with `-1`',
  'no-array-reduceright-empty-literal':
    'Eliminates dead `[].reduceRight(...)` calls',
  'no-object-getownpropertydescriptors-empty':
    'Replaces constant `Object.getOwnPropertyDescriptors({})` with `{}`',
  'no-array-iterators-empty-literal':
    'Eliminates dead `[].entries()`/`.keys()`/`.values()` allocations',
  'no-typed-array-from-empty-string':
    "Uses `new TypedArray(0)` over `TypedArray.from('')`",
  'no-new-urlsearchparams-empty-array':
    'Eliminates throwaway `[]` allocation in `new URLSearchParams([])`',
  'no-double-primitive-coercion-call':
    'Deduplicates redundant nested `Boolean`/`String`/`Number` coercions',
})
