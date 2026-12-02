/**
 * @file Pass 24 (Loops 461–480) authored-source Code-is-Law invariants:
 *   empty-literal array/object/Map/Set/string no-op elimination, numeric
 *   formatting range guards, Math simplification, and invalid Date parsing.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass24SourceInvariantRuleId =
  | 'no-array-join-empty-literal'
  | 'no-array-includes-empty-literal'
  | 'no-array-indexof-empty-literal'
  | 'no-array-at-empty-literal'
  | 'no-object-assign-same-target-source'
  | 'no-object-is-same-ident'
  | 'no-object-getownpropertynames-empty'
  | 'no-map-lookup-after-empty-ctor'
  | 'no-set-lookup-after-empty-ctor'
  | 'no-string-case-trim-on-empty-literal'
  | 'no-string-slice-empty-literal'
  | 'no-string-split-empty-literal-receiver'
  | 'no-number-tofixed-gt-100'
  | 'no-number-toprecision-zero'
  | 'no-number-toexponential-negative'
  | 'no-math-hypot-single-arg'
  | 'no-math-clz32-zero-literal'
  | 'no-math-fround-double-call'
  | 'no-math-trig-exp-zero-literal'
  | 'no-date-parse-empty-string'

export interface Pass24SourceInvariantRule {
  readonly id: Pass24SourceInvariantRuleId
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

function defPass24Rule(
  id: Pass24SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass24SourceInvariantRule {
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

export const PASS24_SOURCE_INVARIANT_RULES: readonly Pass24SourceInvariantRule[] =
  [
    defPass24Rule(
      'no-array-join-empty-literal',
      'v8-perf',
      /\[\s*\]\.join\s*\([^)\n]*\)/u,
      "`[].join(...)` always returns `''`.",
      'code',
      true,
    ),
    defPass24Rule(
      'no-array-includes-empty-literal',
      'v8-perf',
      /\[\s*\]\.includes\s*\([^)\n]*\)/u,
      '`[].includes(...)` always returns `false`.',
      'code',
      true,
    ),
    defPass24Rule(
      'no-array-indexof-empty-literal',
      'v8-perf',
      /\[\s*\]\.indexOf\s*\([^)\n]*\)/u,
      '`[].indexOf(...)` always returns `-1`.',
      'code',
      true,
    ),
    defPass24Rule(
      'no-array-at-empty-literal',
      'v8-perf',
      /\[\s*\]\.at\s*\([^)\n]*\)/u,
      '`[].at(...)` always returns `undefined`.',
      'code',
      true,
    ),
    defPass24Rule(
      'no-object-assign-same-target-source',
      'v8-perf',
      /\bObject\.assign\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/u,
      '`Object.assign(x, x)` copying an object onto itself is a no-op.',
    ),
    defPass24Rule(
      'no-object-is-same-ident',
      'type-safety',
      /\bObject\.is\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/u,
      '`Object.is(x, x)` comparing a value with itself is always `true`.',
    ),
    defPass24Rule(
      'no-object-getownpropertynames-empty',
      'v8-perf',
      /\bObject\.(?:getOwnPropertyNames|getOwnPropertySymbols)\s*\(\s*\{\s*\}\s*\)/u,
      '`Object.getOwnPropertyNames({})` / `getOwnPropertySymbols({})` always return `[]`.',
    ),
    defPass24Rule(
      'no-map-lookup-after-empty-ctor',
      'v8-perf',
      /\bnew\s+Map\s*\(\s*\)\.(?:get|has|delete)\s*\(/u,
      'Looking up or deleting on a freshly created empty `new Map()` always yields empty/false.',
    ),
    defPass24Rule(
      'no-set-lookup-after-empty-ctor',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*\)\.(?:has|delete)\s*\(/u,
      'Checking or deleting on a freshly created empty `new Set()` always returns `false`.',
    ),
    defPass24Rule(
      'no-string-case-trim-on-empty-literal',
      'v8-perf',
      /['"]['"]\.(?:toLowerCase|toUpperCase|trim|trimStart|trimEnd)\s*\(\s*\)/u,
      "Calling `.toLowerCase()`/`.toUpperCase()`/`.trim()` on `''` is always a no-op.",
      'code-with-strings',
      false,
      true,
    ),
    defPass24Rule(
      'no-string-slice-empty-literal',
      'v8-perf',
      /['"]['"]\.slice\s*\(/u,
      "`''.slice(...)` always returns `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass24Rule(
      'no-string-split-empty-literal-receiver',
      'v8-perf',
      /['"]['"]\.split\s*\(/u,
      "Avoid splitting constant empty literal `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass24Rule(
      'no-number-tofixed-gt-100',
      'error-hygiene',
      /\.toFixed\s*\(\s*(?:10[1-9]|1[1-9]\d|[2-9]\d\d)\s*\)/u,
      '`.toFixed()` digits must be between `0` and `100` (throws `RangeError`).',
    ),
    defPass24Rule(
      'no-number-toprecision-zero',
      'error-hygiene',
      /\.toPrecision\s*\(\s*0\s*\)/u,
      '`.toPrecision(0)` throws `RangeError` (precision must be `1..100`).',
    ),
    defPass24Rule(
      'no-number-toexponential-negative',
      'error-hygiene',
      /\.toExponential\s*\(\s*-\d+\s*\)/u,
      '`.toExponential(-n)` throws `RangeError` for negative fraction digits.',
    ),
    defPass24Rule(
      'no-math-hypot-single-arg',
      'v8-perf',
      /\bMath\.hypot\s*\(\s*[^,\n)]+\s*\)/u,
      'Use `Math.abs(x)` instead of single-argument `Math.hypot(x)`.',
    ),
    defPass24Rule(
      'no-math-clz32-zero-literal',
      'v8-perf',
      /\bMath\.clz32\s*\(\s*0\s*\)/u,
      '`Math.clz32(0)` is always constant `32`.',
      'code',
      true,
    ),
    defPass24Rule(
      'no-math-fround-double-call',
      'v8-perf',
      /\bMath\.fround\s*\(\s*Math\.fround\s*\(/u,
      'Remove redundant nested `Math.fround(Math.fround(x))` call.',
      'code',
      true,
    ),
    defPass24Rule(
      'no-math-trig-exp-zero-literal',
      'v8-perf',
      /\bMath\.(?:exp|sin|tan|asin|atan|sinh|tanh)\s*\(\s*0\s*\)/u,
      'Avoid constant `Math.exp(0)` (`1`) or `Math.sin(0)`/`tan(0)` (`0`) calls on literal `0`.',
    ),
    defPass24Rule(
      'no-date-parse-empty-string',
      'error-hygiene',
      /\bDate\.parse\s*\(\s*['"]['"]\s*\)|\bnew\s+Date\s*\(\s*['"]['"]\s*\)/u,
      "`Date.parse('')` and `new Date('')` always produce `NaN` / Invalid Date.",
      'code-with-strings',
    ),
  ] as const

export const PASS24_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass24SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-join-empty-literal': "Replaces `[].join(...)` with constant `''`",
  'no-array-includes-empty-literal':
    'Replaces `[].includes(...)` with constant `false`',
  'no-array-indexof-empty-literal':
    'Replaces `[].indexOf(...)` with constant `-1`',
  'no-array-at-empty-literal':
    'Replaces `[].at(...)` with constant `undefined`',
  'no-object-assign-same-target-source':
    'Removes no-op `Object.assign(x, x)` self-copy calls',
  'no-object-is-same-ident':
    'Catches tautological `Object.is(x, x)` self-comparisons',
  'no-object-getownpropertynames-empty':
    'Eliminates trivial `Object.getOwnPropertyNames({})` allocations',
  'no-map-lookup-after-empty-ctor':
    'Catches dead lookups on freshly constructed empty `new Map()` instances',
  'no-set-lookup-after-empty-ctor':
    'Catches dead lookups on freshly constructed empty `new Set()` instances',
  'no-string-case-trim-on-empty-literal':
    "Removes no-op case/trim calls on empty `''` string literals",
  'no-string-slice-empty-literal':
    "Removes no-op `.slice(...)` calls on empty `''` string literals",
  'no-string-split-empty-literal-receiver':
    "Removes redundant `.split(...)` calls on constant empty `''` literals",
  'no-number-tofixed-gt-100':
    'Prevents runtime `RangeError` from `.toFixed(>100)` calls',
  'no-number-toprecision-zero':
    'Prevents runtime `RangeError` from `.toPrecision(0)` calls',
  'no-number-toexponential-negative':
    'Prevents runtime `RangeError` from negative `.toExponential(-n)` calls',
  'no-math-hypot-single-arg':
    'Uses faster `Math.abs(x)` over single-arg `Math.hypot(x)`',
  'no-math-clz32-zero-literal':
    'Replaces constant `Math.clz32(0)` with literal `32`',
  'no-math-fround-double-call':
    'Removes redundant nested `Math.fround(Math.fround(x))` calls',
  'no-math-trig-exp-zero-literal':
    'Removes constant `Math.exp(0)` / `Math.sin(0)` calls on literal `0`',
  'no-date-parse-empty-string':
    "Prevents Invalid Date / `NaN` from `Date.parse('')` and `new Date('')`",
})
