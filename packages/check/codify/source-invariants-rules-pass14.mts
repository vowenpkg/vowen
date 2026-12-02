/**
 * @file Pass 14 (Loops 261–280) authored-source Code-is-Law invariants:
 *   V8 performance, allocation-free Array/String/Set/Map/Math/JSON idioms,
 *   and in-place mutation prevention.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass14SourceInvariantRuleId =
  | 'no-array-concat-empty-arg'
  | 'no-array-slice-negative-zero'
  | 'no-inplace-copywithin'
  | 'no-empty-array-fill'
  | 'no-empty-array-transform'
  | 'no-string-trim-twice'
  | 'no-string-replace-self-noop'
  | 'no-string-slice-zero-length'
  | 'no-string-prefix-slice-eq'
  | 'no-string-suffix-slice-eq'
  | 'no-string-literal-concat-method'
  | 'no-object-assign-empty-empty'
  | 'no-object-keys-negative-length'
  | 'no-collection-negative-size'
  | 'no-new-set-redundant-spread'
  | 'no-exponent-zero-or-one-literal'
  | 'no-math-round-double-call'
  | 'no-math-abs-double-call'
  | 'no-math-min-max-same-arg'
  | 'no-json-stringify-function-or-symbol'

export interface Pass14SourceInvariantRule {
  readonly id: Pass14SourceInvariantRuleId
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

function defPass14Rule(
  id: Pass14SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass14SourceInvariantRule {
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

export const PASS14_SOURCE_INVARIANT_RULES: readonly Pass14SourceInvariantRule[] =
  [
    defPass14Rule(
      'no-array-concat-empty-arg',
      'v8-perf',
      /\.concat\s*\(\s*\[\s*\]\s*\)/u,
      'Avoid `.concat([])` no-op allocation; use `[...arr]` if cloning.',
    ),
    defPass14Rule(
      'no-array-slice-negative-zero',
      'modern-node',
      /\.slice\s*\(\s*-0\s*\)/u,
      'Avoid `.slice(-0)`; `-0` equals `0` and copies the entire sequence.',
    ),
    defPass14Rule(
      'no-inplace-copywithin',
      'immutability',
      /\.copyWithin\s*\(/u,
      'Avoid in-place `.copyWithin()` mutation; construct a new array cleanly.',
    ),
    defPass14Rule(
      'no-empty-array-fill',
      'v8-perf',
      /\[\s*\]\.fill\s*\(/u,
      '`[].fill(...)` on a zero-length array is always a no-op returning `[]`.',
    ),
    defPass14Rule(
      'no-empty-array-transform',
      'v8-perf',
      /\[\s*\]\.(?:toReversed|toSorted|slice|flat)\s*\(/u,
      'Remove dead `.toReversed()`/`.toSorted()`/`.slice()`/`.flat()` calls on empty `[]` literals.',
    ),
    defPass14Rule(
      'no-string-trim-twice',
      'v8-perf',
      /\.trim\s*\(\s*\)\.trim(?:Start|End)?\s*\(\s*\)/u,
      'Remove redundant chained `.trim().trim*()` call.',
      'code',
      true,
    ),
    defPass14Rule(
      'no-string-replace-self-noop',
      'v8-perf',
      /\.replace(?:All)?\s*\(\s*(['"][^'"\n]+['"])\s*,\s*\1\s*\)/u,
      '`.replace(x, x)` replacing a string with itself is a no-op.',
      'code-with-strings',
    ),
    defPass14Rule(
      'no-string-slice-zero-length',
      'v8-perf',
      /([A-Za-z_$][\w$]*)\.slice\s*\(\s*0\s*,\s*\1\.length\s*\)/u,
      '`x.slice(0, x.length)` is a redundant copy; use `x` or `[...x]`.',
    ),
    defPass14Rule(
      'no-string-prefix-slice-eq',
      'v8-perf',
      /\.slice\s*\(\s*0\s*,\s*\d+\s*\)\s*[!=]==\s*['"][^'"\n]+['"]/u,
      'Use `.startsWith(...)` instead of allocating a substring via `.slice(0, n) === "..."`.',
      'code-with-strings',
    ),
    defPass14Rule(
      'no-string-suffix-slice-eq',
      'v8-perf',
      /\.slice\s*\(\s*-\d+\s*\)\s*[!=]==\s*['"][^'"\n]+['"]/u,
      'Use `.endsWith(...)` instead of allocating a substring via `.slice(-n) === "..."`.',
      'code-with-strings',
    ),
    defPass14Rule(
      'no-string-literal-concat-method',
      'modern-node',
      /['"][^'"\n]*['"]\.concat\s*\(/u,
      "Use template literals or `+` instead of `'...'.concat(...)`.",
      'code-with-strings',
      false,
      true,
    ),
    defPass14Rule(
      'no-object-assign-empty-empty',
      'v8-perf',
      /\bObject\.assign\s*\(\s*\{\s*\}\s*,\s*\{\s*\}\s*\)/u,
      'Use `{}` directly instead of `Object.assign({}, {})`.',
      'code',
      true,
    ),
    defPass14Rule(
      'no-object-keys-negative-length',
      'type-safety',
      /\bObject\.keys\s*\([^)\n]+\)\.length\s*<\s*0\b/u,
      '`Object.keys(...).length < 0` is always `false`.',
    ),
    defPass14Rule(
      'no-collection-negative-size',
      'type-safety',
      /\.size\s*<\s*0\b/u,
      'Map/Set `.size < 0` is mathematically impossible and always `false`.',
    ),
    defPass14Rule(
      'no-new-set-redundant-spread',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*\[\s*\.\.\.\s*([A-Za-z_$][\w$]*)\s*\]\s*\)/u,
      'Pass the iterable directly to `new Set(iter)` instead of allocating `[...iter]`.',
      'code',
      true,
    ),
    defPass14Rule(
      'no-exponent-zero-or-one-literal',
      'v8-perf',
      /\*\*\s*[01](?![.\d])/u,
      'Avoid trivial `x ** 0` / `x ** 1` exponentiation; use `1` or `x`.',
    ),
    defPass14Rule(
      'no-math-round-double-call',
      'v8-perf',
      /\bMath\.(?:floor|ceil|round|trunc)\s*\(\s*Math\.(?:floor|ceil|round|trunc)\s*\(/u,
      'Remove redundant nested `Math.floor`/`ceil`/`round`/`trunc` call.',
    ),
    defPass14Rule(
      'no-math-abs-double-call',
      'v8-perf',
      /\bMath\.abs\s*\(\s*Math\.abs\s*\(/u,
      'Remove redundant nested `Math.abs(Math.abs(x))` call.',
      'code',
      true,
    ),
    defPass14Rule(
      'no-math-min-max-same-arg',
      'v8-perf',
      /\bMath\.(?:min|max)\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/u,
      '`Math.min(x, x)` / `Math.max(x, x)` with identical arguments is redundant.',
    ),
    defPass14Rule(
      'no-json-stringify-function-or-symbol',
      'error-hygiene',
      /\bJSON\.stringify\s*\(\s*(?:Symbol\s*\(|(?:\(\s*\)|[A-Za-z_$][\w$]*)\s*=>)/u,
      '`JSON.stringify()` on a function or `Symbol` always returns `undefined`.',
    ),
  ] as const

export const PASS14_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass14SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-concat-empty-arg':
    'Eliminates no-op `.concat([])` array allocations',
  'no-array-slice-negative-zero':
    'Eliminates ambiguous `.slice(-0)` full-copy calls',
  'no-inplace-copywithin':
    'Eliminates in-place `.copyWithin()` array mutations',
  'no-empty-array-fill': 'Removes no-op `[].fill(...)` calls on empty literals',
  'no-empty-array-transform':
    'Removes dead transform calls on empty array literals',
  'no-string-trim-twice': 'Eliminates redundant `.trim().trim*()` double scans',
  'no-string-replace-self-noop':
    'Removes no-op `.replace(x, x)` calls with identical arguments',
  'no-string-slice-zero-length':
    'Eliminates redundant `x.slice(0, x.length)` copies',
  'no-string-prefix-slice-eq':
    'Replaces allocating `.slice(0, n) === ...` checks with `.startsWith()`',
  'no-string-suffix-slice-eq':
    'Replaces allocating `.slice(-n) === ...` checks with `.endsWith()`',
  'no-string-literal-concat-method':
    "Replaces `'...'.concat(...)` with concise template literals",
  'no-object-assign-empty-empty':
    'Replaces `Object.assign({}, {})` call overhead with `{}`',
  'no-object-keys-negative-length':
    'Catches always-false `Object.keys(...).length < 0` checks',
  'no-collection-negative-size':
    'Catches always-false Map/Set `.size < 0` checks',
  'no-new-set-redundant-spread':
    'Eliminates intermediate `[...iter]` allocations in `new Set([...iter])`',
  'no-exponent-zero-or-one-literal':
    'Removes trivial `x ** 0` and `x ** 1` exponentiation',
  'no-math-round-double-call':
    'Removes redundant nested `Math.floor`/`ceil`/`round`/`trunc` calls',
  'no-math-abs-double-call':
    'Removes redundant nested `Math.abs(Math.abs(x))` calls',
  'no-math-min-max-same-arg':
    'Catches redundant `Math.min(x, x)` / `Math.max(x, x)` calls',
  'no-json-stringify-function-or-symbol':
    'Prevents `undefined` output from `JSON.stringify()` on functions or Symbols',
})
