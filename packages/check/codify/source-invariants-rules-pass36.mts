/**
 * @file Pass 36 (Loops 701–720) authored-source Code-is-Law invariants:
 *   ES2025/Node 26 `RegExp.escape`, `Iterator.from`, `Set` algebra, and
 *   `Error.isError` guards, plus sync generators, Promise/Error/JSON hygiene,
 *   dead loops/switches, and unused collection/controller allocations.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass36SourceInvariantRuleId =
  | 'no-sync-generator-empty-body'
  | 'no-promise-resolve-promise-reject'
  | 'no-throw-new-non-error-builtin'
  | 'no-error-iserror-literal'
  | 'no-json-parse-invalid-js-tokens'
  | 'no-regexp-escape-empty-string'
  | 'no-console-log-undefined-literal'
  | 'no-iterator-from-empty-array'
  | 'no-set-union-empty-set'
  | 'no-set-intersection-empty-set'
  | 'no-while-true-immediate-break'
  | 'no-do-while-immediate-break'
  | 'no-for-of-empty-string-literal'
  | 'no-switch-empty-default-only'
  | 'no-unused-new-weakmap-statement'
  | 'no-unused-new-weakset-statement'
  | 'no-unused-new-abort-controller-stmt'
  | 'no-set-clear-after-empty-ctor'
  | 'no-map-clear-after-empty-ctor'
  | 'no-export-default-null'

export interface Pass36SourceInvariantRule {
  readonly id: Pass36SourceInvariantRuleId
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

function defPass36Rule(
  id: Pass36SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass36SourceInvariantRule {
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

export const PASS36_SOURCE_INVARIANT_RULES: readonly Pass36SourceInvariantRule[] =
  [
    defPass36Rule(
      'no-sync-generator-empty-body',
      'v8-perf',
      /\bfunction\*\s+[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{\s*\}/u,
      'Remove empty `function*` generator that never yields.',
    ),
    defPass36Rule(
      'no-promise-resolve-promise-reject',
      'error-hygiene',
      /\bPromise\.resolve\s*\(\s*Promise\.reject\s*\(/u,
      'Avoid wrapping `Promise.reject(...)` in `Promise.resolve(...)`; return the rejection directly.',
    ),
    defPass36Rule(
      'no-throw-new-non-error-builtin',
      'error-hygiene',
      /\bthrow\s+new\s+(?:Date|Map|Set|RegExp|URL|WeakMap|WeakSet)\s*\(/u,
      'Throw an `Error` instance instead of a non-Error built-in object.',
    ),
    defPass36Rule(
      'no-error-iserror-literal',
      'v8-perf',
      /\bError\.isError\s*\(\s*(?:null|undefined|\d+|true|false|['"][^'"\n]*['"])\s*\)/u,
      '`Error.isError()` on a primitive literal always returns `false`.',
      'code-with-strings',
    ),
    defPass36Rule(
      'no-json-parse-invalid-js-tokens',
      'error-hygiene',
      /\bJSON\.parse\s*\(\s*['"](?:undefined|NaN|Infinity)['"]\s*\)/u,
      "`JSON.parse('undefined'|'NaN'|'Infinity')` always throws `SyntaxError`.",
      'code-with-strings',
    ),
    defPass36Rule(
      'no-regexp-escape-empty-string',
      'v8-perf',
      /\bRegExp\.escape\s*\(\s*['"]['"]\s*\)/u,
      "`RegExp.escape('')` always returns `''`.",
      'code-with-strings',
      true,
    ),
    defPass36Rule(
      'no-console-log-undefined-literal',
      'tooling',
      /\bconsole\.log\s*\(\s*undefined\s*\)/u,
      'Avoid logging literal `undefined` via `console.log(undefined)`.',
    ),
    defPass36Rule(
      'no-iterator-from-empty-array',
      'v8-perf',
      /\bIterator\.from\s*\(\s*\[\s*\]\s*\)/u,
      'Avoid allocating a dead empty iterator via `Iterator.from([])`.',
    ),
    defPass36Rule(
      'no-set-union-empty-set',
      'v8-perf',
      /\.(?:union|difference|symmetricDifference)\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      'Combining a `Set` with an empty `new Set()` via `.union`/`.difference`/`.symmetricDifference` is a no-op copy.',
    ),
    defPass36Rule(
      'no-set-intersection-empty-set',
      'v8-perf',
      /\.(?:intersection|isSubsetOf)\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      'Intersecting or subset-testing with an empty `new Set()` always yields empty / `size === 0`.',
    ),
    defPass36Rule(
      'no-while-true-immediate-break',
      'error-hygiene',
      /\bwhile\s*\(\s*true\s*\)\s*\{\s*break\s*;?\s*\}/u,
      'Remove dead `while (true) { break }` loop.',
    ),
    defPass36Rule(
      'no-do-while-immediate-break',
      'error-hygiene',
      /\bdo\s*\{\s*break\s*;?\s*\}\s*while\s*\(/u,
      'Remove dead `do { break } while (...)` loop.',
    ),
    defPass36Rule(
      'no-for-of-empty-string-literal',
      'error-hygiene',
      /\bfor\s*\(\s*(?:const|let)\s+[A-Za-z_$][\w$]*\s+of\s+['"]['"]\s*\)/u,
      "Remove dead `for (... of '')` loop over an empty string literal.",
      'code-with-strings',
    ),
    defPass36Rule(
      'no-switch-empty-default-only',
      'error-hygiene',
      /\bswitch\s*\([^)\n]+\)\s*\{\s*default\s*:\s*\}/u,
      'Remove no-op `switch (x) { default: }` statement.',
    ),
    defPass36Rule(
      'no-unused-new-weakmap-statement',
      'v8-perf',
      /^[ \t]*new\s+WeakMap\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new WeakMap()` allocation statement.',
    ),
    defPass36Rule(
      'no-unused-new-weakset-statement',
      'v8-perf',
      /^[ \t]*new\s+WeakSet\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new WeakSet()` allocation statement.',
    ),
    defPass36Rule(
      'no-unused-new-abort-controller-stmt',
      'v8-perf',
      /^[ \t]*new\s+AbortController\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new AbortController()` allocation statement.',
    ),
    defPass36Rule(
      'no-set-clear-after-empty-ctor',
      'v8-perf',
      /\bnew\s+Set\s*\(\s*\)\.clear\s*\(\s*\)/u,
      'Calling `.clear()` on a freshly created empty `new Set()` is a no-op.',
    ),
    defPass36Rule(
      'no-map-clear-after-empty-ctor',
      'v8-perf',
      /\bnew\s+Map\s*\(\s*\)\.clear\s*\(\s*\)/u,
      'Calling `.clear()` on a freshly created empty `new Map()` is a no-op.',
    ),
    defPass36Rule(
      'no-export-default-null',
      'esm',
      /\bexport\s+default\s+null\b/u,
      'Avoid exporting `export default null`; export named symbols instead.',
    ),
  ] as const

export const PASS36_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass36SourceInvariantRuleId, string>
> = Object.freeze({
  'no-sync-generator-empty-body': 'Removes dead empty `function*` generators',
  'no-promise-resolve-promise-reject':
    'Simplifies redundant `Promise.resolve(Promise.reject(...))` wrappers',
  'no-throw-new-non-error-builtin':
    'Preserves stack traces by banning throwing non-Error built-in instances',
  'no-error-iserror-literal':
    'Eliminates constant-false `Error.isError(<literal>)` checks',
  'no-json-parse-invalid-js-tokens':
    "Prevents guaranteed `SyntaxError` from `JSON.parse('undefined'|'NaN')`",
  'no-regexp-escape-empty-string':
    "Replaces constant `RegExp.escape('')` with `''`",
  'no-console-log-undefined-literal':
    'Prevents meaningless `console.log(undefined)` output',
  'no-iterator-from-empty-array':
    'Eliminates dead `Iterator.from([])` empty iterator allocations',
  'no-set-union-empty-set':
    'Eliminates no-op Set algebra calls against empty `new Set()`',
  'no-set-intersection-empty-set':
    'Catches degenerate `.intersection(new Set())` / `.isSubsetOf(new Set())` calls',
  'no-while-true-immediate-break':
    'Removes dead `while (true) { break }` loops',
  'no-do-while-immediate-break':
    'Removes dead `do { break } while (...)` loops',
  'no-for-of-empty-string-literal': "Removes dead `for (... of '')` loops",
  'no-switch-empty-default-only':
    'Removes no-op `switch (x) { default: }` statements',
  'no-unused-new-weakmap-statement':
    'Removes discarded `new WeakMap()` allocation statements',
  'no-unused-new-weakset-statement':
    'Removes discarded `new WeakSet()` allocation statements',
  'no-unused-new-abort-controller-stmt':
    'Removes discarded `new AbortController()` allocation statements',
  'no-set-clear-after-empty-ctor': 'Removes no-op `new Set().clear()` calls',
  'no-map-clear-after-empty-ctor': 'Removes no-op `new Map().clear()` calls',
  'no-export-default-null':
    'Prevents meaningless `export default null` module exports',
})
