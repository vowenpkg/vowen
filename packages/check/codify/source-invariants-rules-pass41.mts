/**
 * @file Pass 41 (Loops 801–820) authored-source Code-is-Law invariants: ES2025
 *   Set/Array.fromAsync/groupBy empty guards, constant `JSON.stringify` literal
 *   folding, empty named imports, empty `if` blocks, dead WeakSet/WeakMap
 *   lookups, and invalid `Date` constructors.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass41SourceInvariantRuleId =
  | 'no-set-issupersetof-empty-set'
  | 'no-set-isdisjointfrom-empty-set'
  | 'no-aggregate-error-empty-message'
  | 'no-json-stringify-null-literal'
  | 'no-json-stringify-boolean-literal'
  | 'no-json-stringify-empty-object'
  | 'no-json-stringify-empty-array'
  | 'no-json-stringify-empty-string'
  | 'no-import-empty-named-braces'
  | 'no-array-from-async-empty-string'
  | 'no-empty-if-only-block'
  | 'no-void-console-call'
  | 'no-set-delete-after-empty-ctor-arg'
  | 'no-weakmap-lookup-after-empty-ctor'
  | 'no-new-date-nan-arg'
  | 'no-new-date-undefined-arg'
  | 'no-date-utc-empty-call'
  | 'no-array-from-async-empty-array'
  | 'no-object-groupby-empty-array'
  | 'no-map-groupby-empty-array'

export interface Pass41SourceInvariantRule {
  readonly id: Pass41SourceInvariantRuleId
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

function defPass41Rule(
  id: Pass41SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass41SourceInvariantRule {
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

export const PASS41_SOURCE_INVARIANT_RULES: readonly Pass41SourceInvariantRule[] =
  [
    defPass41Rule(
      'no-set-issupersetof-empty-set',
      'v8-perf',
      /\.isSupersetOf\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      '`.isSupersetOf(new Set())` always returns `true`.',
    ),
    defPass41Rule(
      'no-set-isdisjointfrom-empty-set',
      'v8-perf',
      /\.isDisjointFrom\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      '`.isDisjointFrom(new Set())` always returns `true`.',
    ),
    defPass41Rule(
      'no-aggregate-error-empty-message',
      'error-hygiene',
      /\bnew\s+AggregateError\s*\([^,\n]+,\s*['"]['"]\s*\)/u,
      'Pass a descriptive summary message to `new AggregateError(errors, message)`.',
      'code-with-strings',
    ),
    defPass41Rule(
      'no-json-stringify-null-literal',
      'v8-perf',
      /\bJSON\.stringify\s*\(\s*null\s*\)/u,
      "`JSON.stringify(null)` always returns `'null'`.",
      'code',
      true,
    ),
    defPass41Rule(
      'no-json-stringify-boolean-literal',
      'v8-perf',
      /\bJSON\.stringify\s*\(\s*(?:true|false)\s*\)/u,
      "`JSON.stringify(true)` / `JSON.stringify(false)` always return `'true'` / `'false'`.",
      'code',
      true,
    ),
    defPass41Rule(
      'no-json-stringify-empty-object',
      'v8-perf',
      /\bJSON\.stringify\s*\(\s*\{\s*\}\s*\)/u,
      "`JSON.stringify({})` always returns `'{}'`.",
      'code',
      true,
    ),
    defPass41Rule(
      'no-json-stringify-empty-array',
      'v8-perf',
      /\bJSON\.stringify\s*\(\s*\[\s*\]\s*\)/u,
      "`JSON.stringify([])` always returns `'[]'`.",
      'code',
      true,
    ),
    defPass41Rule(
      'no-json-stringify-empty-string',
      'v8-perf',
      /\bJSON\.stringify\s*\(\s*['"]['"]\s*\)/u,
      "`JSON.stringify('')` always returns `'\"\"'`.",
      'code-with-strings',
      true,
    ),
    defPass41Rule(
      'no-import-empty-named-braces',
      'esm',
      /\bimport\s+\{\s*\}\s+from\s+['"][^'"]+['"]/u,
      "Avoid empty named import `import {} from '...'`; remove or use a side-effect import if required.",
      'code-with-strings',
    ),
    defPass41Rule(
      'no-array-from-async-empty-string',
      'v8-perf',
      /\bArray\.fromAsync\s*\(\s*['"]['"]\s*\)/u,
      "`Array.fromAsync('')` always resolves to `[]`.",
      'code-with-strings',
    ),
    defPass41Rule(
      'no-empty-if-only-block',
      'error-hygiene',
      /\bif\s*\([^)\n]+\)\s*\{\s*\}(?!\s*else\b)/u,
      'Remove empty `if (...) {}` statement block.',
    ),
    defPass41Rule(
      'no-void-console-call',
      'tooling',
      /\bvoid\s+console\.(?:log|warn|error|info)\s*\(/u,
      'Remove redundant `void` operator before `console.*()` (already returns `undefined`).',
    ),
    defPass41Rule(
      'no-set-delete-after-empty-ctor-arg',
      'v8-perf',
      /\bnew\s+WeakSet\s*\(\s*\)\.(?:has|delete)\s*\(/u,
      'Checking or deleting on a freshly created empty `new WeakSet()` always returns `false`.',
    ),
    defPass41Rule(
      'no-weakmap-lookup-after-empty-ctor',
      'v8-perf',
      /\bnew\s+WeakMap\s*\(\s*\)\.(?:get|has|delete)\s*\(/u,
      'Looking up or deleting on a freshly created empty `new WeakMap()` always yields empty/false.',
    ),
    defPass41Rule(
      'no-new-date-nan-arg',
      'error-hygiene',
      /\bnew\s+Date\s*\(\s*NaN\s*\)/u,
      '`new Date(NaN)` always constructs an Invalid Date.',
    ),
    defPass41Rule(
      'no-new-date-undefined-arg',
      'error-hygiene',
      /\bnew\s+Date\s*\(\s*undefined\s*\)/u,
      '`new Date(undefined)` always constructs an Invalid Date; use `new Date()`.',
    ),
    defPass41Rule(
      'no-date-utc-empty-call',
      'error-hygiene',
      /\bDate\.UTC\s*\(\s*\)/u,
      '`Date.UTC()` with no arguments always returns `NaN`.',
    ),
    defPass41Rule(
      'no-array-from-async-empty-array',
      'v8-perf',
      /\bArray\.fromAsync\s*\(\s*\[\s*\]\s*\)/u,
      '`Array.fromAsync([])` always resolves to `[]`.',
    ),
    defPass41Rule(
      'no-object-groupby-empty-array',
      'v8-perf',
      /\bObject\.groupBy\s*\(\s*\[\s*\]\s*,/u,
      '`Object.groupBy([], fn)` always returns `{ __proto__: null }`.',
    ),
    defPass41Rule(
      'no-map-groupby-empty-array',
      'v8-perf',
      /\bMap\.groupBy\s*\(\s*\[\s*\]\s*,/u,
      '`Map.groupBy([], fn)` always returns an empty `Map`.',
    ),
  ] as const

export const PASS41_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass41SourceInvariantRuleId, string>
> = Object.freeze({
  'no-set-issupersetof-empty-set':
    'Catches tautological `.isSupersetOf(new Set())` checks',
  'no-set-isdisjointfrom-empty-set':
    'Catches tautological `.isDisjointFrom(new Set())` checks',
  'no-aggregate-error-empty-message':
    'Ensures `AggregateError` instances carry descriptive summary messages',
  'no-json-stringify-null-literal':
    "Replaces constant `JSON.stringify(null)` with `'null'`",
  'no-json-stringify-boolean-literal':
    "Replaces constant `JSON.stringify(true|false)` with `'true'|'false'`",
  'no-json-stringify-empty-object':
    "Replaces constant `JSON.stringify({})` with `'{}'`",
  'no-json-stringify-empty-array':
    "Replaces constant `JSON.stringify([])` with `'[]'`",
  'no-json-stringify-empty-string':
    'Replaces constant `JSON.stringify("")` with `\'""\'`',
  'no-import-empty-named-braces':
    "Removes dead `import {} from '...'` empty named import statements",
  'no-array-from-async-empty-string':
    "Eliminates dead `Array.fromAsync('')` allocations",
  'no-empty-if-only-block': 'Removes dead empty `if (...) {}` blocks',
  'no-void-console-call': 'Removes redundant `void` before `console.*()` calls',
  'no-set-delete-after-empty-ctor-arg':
    'Catches dead lookups on freshly created empty `new WeakSet()` instances',
  'no-weakmap-lookup-after-empty-ctor':
    'Catches dead lookups on freshly created empty `new WeakMap()` instances',
  'no-new-date-nan-arg': 'Prevents Invalid Date from `new Date(NaN)`',
  'no-new-date-undefined-arg':
    'Prevents Invalid Date from `new Date(undefined)`',
  'no-date-utc-empty-call': 'Prevents guaranteed `NaN` from `Date.UTC()`',
  'no-array-from-async-empty-array':
    'Eliminates dead `Array.fromAsync([])` allocations',
  'no-object-groupby-empty-array':
    'Eliminates dead `Object.groupBy([], fn)` calls',
  'no-map-groupby-empty-array': 'Eliminates dead `Map.groupBy([], fn)` calls',
})
