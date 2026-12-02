/**
 * @file Pass 49 (Loops 961–980) authored-source Code-is-Law invariants:
 *   empty-collection copy & spread elimination (`[...[]]`, `{ ...{} }`,
 *   `Array.from(new Set())`), Math constant folding, `Number.NaN`/`Infinity`
 *   checks, `String.raw({ raw: [] })`, and empty-string match/search/locale
 *   ops.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass49SourceInvariantRuleId =
  | 'no-array-from-empty-set'
  | 'no-array-from-empty-map'
  | 'no-spread-empty-array-literal'
  | 'no-spread-empty-object-literal'
  | 'no-object-fromentries-empty-map'
  | 'no-new-set-from-empty-set'
  | 'no-new-map-from-empty-map'
  | 'no-math-abs-positive-literal'
  | 'no-math-log-e-literal'
  | 'no-math-hypot-zero-zero'
  | 'no-math-atan2-zero-zero'
  | 'no-math-imul-one-arg'
  | 'no-math-log1p-neg-one'
  | 'no-math-log-zero-literal'
  | 'no-number-isinteger-number-nan'
  | 'no-number-isfinite-number-infinity'
  | 'no-string-raw-empty-raw-array'
  | 'no-string-match-empty-receiver'
  | 'no-string-search-empty-receiver'
  | 'no-string-tolocalecase-empty-receiver'

export interface Pass49SourceInvariantRule {
  readonly id: Pass49SourceInvariantRuleId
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

function defPass49Rule(
  id: Pass49SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass49SourceInvariantRule {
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

export const PASS49_SOURCE_INVARIANT_RULES: readonly Pass49SourceInvariantRule[] =
  [
    defPass49Rule(
      'no-array-from-empty-set',
      'v8-perf',
      /\bArray\.from\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      '`Array.from(new Set())` always allocates an empty `[]`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-array-from-empty-map',
      'v8-perf',
      /\bArray\.from\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/u,
      '`Array.from(new Map())` always allocates an empty `[]`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-spread-empty-array-literal',
      'v8-perf',
      /\[\s*\.\.\.\s*\[\s*\]\s*\]/u,
      'Use `[]` instead of spreading a throwaway empty array `[...[]]`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-spread-empty-object-literal',
      'v8-perf',
      /\{\s*\.\.\.\s*\{\s*\}\s*\}/u,
      'Use `{}` instead of spreading a throwaway empty object `{ ...{} }`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-object-fromentries-empty-map',
      'v8-perf',
      /\bObject\.fromEntries\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/u,
      '`Object.fromEntries(new Map())` always allocates an empty `{}`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-new-set-from-empty-set',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      'Use `new Set()` instead of nesting `new Set(new Set())`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-new-map-from-empty-map',
      'v8-perf',
      /\bnew\s+Map\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/u,
      'Use `new Map()` instead of nesting `new Map(new Map())`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-math-abs-positive-literal',
      'v8-perf',
      /\bMath\.abs\s*\(\s*[1-9]\d*(?:\.\d+)?\s*\)/u,
      'Replace constant `Math.abs(n)` on a positive literal with `n`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-math-log-e-literal',
      'v8-perf',
      /\bMath\.log\s*\(\s*Math\.E\s*\)/u,
      '`Math.log(Math.E)` is always constant `1`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-math-hypot-zero-zero',
      'v8-perf',
      /\bMath\.hypot\s*\(\s*0\s*,\s*0\s*\)/u,
      '`Math.hypot(0, 0)` is always constant `0`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-math-atan2-zero-zero',
      'v8-perf',
      /\bMath\.atan2\s*\(\s*0\s*,\s*0\s*\)/u,
      '`Math.atan2(0, 0)` is always constant `0`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-math-imul-one-arg',
      'v8-perf',
      /\bMath\.imul\s*\(\s*(?:1\s*,\s*[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*\s*,\s*1)\s*\)/u,
      'Avoid obscure `Math.imul(x, 1)` 32-bit identity multiplication.',
    ),
    defPass49Rule(
      'no-math-log1p-neg-one',
      'error-hygiene',
      /\bMath\.log1p\s*\(\s*-1\s*\)/u,
      '`Math.log1p(-1)` always evaluates to `-Infinity`.',
    ),
    defPass49Rule(
      'no-math-log-zero-literal',
      'error-hygiene',
      /\bMath\.(?:log|log2|log10)\s*\(\s*0\s*\)/u,
      '`Math.log(0)` / `log2(0)` / `log10(0)` always evaluate to `-Infinity`.',
    ),
    defPass49Rule(
      'no-number-isinteger-number-nan',
      'v8-perf',
      /\bNumber\.(?:isInteger|isSafeInteger)\s*\(\s*Number\.NaN\s*\)/u,
      '`Number.isInteger(Number.NaN)` / `isSafeInteger(Number.NaN)` always return `false`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-number-isfinite-number-infinity',
      'v8-perf',
      /\bNumber\.isFinite\s*\(\s*Number\.(?:POSITIVE|NEGATIVE)_INFINITY\s*\)/u,
      '`Number.isFinite(Number.POSITIVE_INFINITY|NEGATIVE_INFINITY)` always returns `false`.',
      'code',
      true,
    ),
    defPass49Rule(
      'no-string-raw-empty-raw-array',
      'v8-perf',
      /\bString\.raw\s*\(\s*\{\s*raw\s*:\s*\[\s*\]\s*\}\s*\)/u,
      "`String.raw({ raw: [] })` always returns `''`.",
      'code',
      true,
    ),
    defPass49Rule(
      'no-string-match-empty-receiver',
      'v8-perf',
      /['"]['"]\.match\s*\(/u,
      "Avoid calling `.match()` on constant empty string `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass49Rule(
      'no-string-search-empty-receiver',
      'v8-perf',
      /['"]['"]\.search\s*\(/u,
      "Avoid calling `.search()` on constant empty string `''`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass49Rule(
      'no-string-tolocalecase-empty-receiver',
      'v8-perf',
      /['"]['"]\.toLocale(?:Lower|Upper)Case\s*\(\s*\)/u,
      "Calling `.toLocaleLowerCase()`/`.toLocaleUpperCase()` on `''` is always a no-op.",
      'code-with-strings',
      false,
      true,
    ),
  ] as const

export const PASS49_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass49SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-from-empty-set': 'Replaces `Array.from(new Set())` with `[]`',
  'no-array-from-empty-map': 'Replaces `Array.from(new Map())` with `[]`',
  'no-spread-empty-array-literal': 'Replaces `[...[]]` with literal `[]`',
  'no-spread-empty-object-literal': 'Replaces `{ ...{} }` with literal `{}`',
  'no-object-fromentries-empty-map':
    'Replaces `Object.fromEntries(new Map())` with `{}`',
  'no-new-set-from-empty-set': 'Removes nested `new Set(new Set())` allocation',
  'no-new-map-from-empty-map': 'Removes nested `new Map(new Map())` allocation',
  'no-math-abs-positive-literal':
    'Replaces constant `Math.abs(n)` with literal `n`',
  'no-math-log-e-literal': 'Replaces constant `Math.log(Math.E)` with `1`',
  'no-math-hypot-zero-zero': 'Replaces constant `Math.hypot(0, 0)` with `0`',
  'no-math-atan2-zero-zero': 'Replaces constant `Math.atan2(0, 0)` with `0`',
  'no-math-imul-one-arg':
    'Removes obscure `Math.imul(x, 1)` identity multiplications',
  'no-math-log1p-neg-one': 'Catches guaranteed `-Infinity` in `Math.log1p(-1)`',
  'no-math-log-zero-literal':
    'Catches guaranteed `-Infinity` in `Math.log(0)` / `log2(0)` / `log10(0)`',
  'no-number-isinteger-number-nan':
    'Replaces constant `Number.isInteger(Number.NaN)` with `false`',
  'no-number-isfinite-number-infinity':
    'Replaces constant `Number.isFinite(Number.*_INFINITY)` with `false`',
  'no-string-raw-empty-raw-array':
    "Replaces constant `String.raw({ raw: [] })` with `''`",
  'no-string-match-empty-receiver':
    "Eliminates trivial `.match()` calls on constant `''`",
  'no-string-search-empty-receiver':
    "Eliminates trivial `.search()` calls on constant `''`",
  'no-string-tolocalecase-empty-receiver':
    "Eliminates no-op locale case conversions on constant `''`",
})
