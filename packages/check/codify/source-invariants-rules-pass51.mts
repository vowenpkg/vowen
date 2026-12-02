/**
 * @file Pass 51 (Loops 1,001–1,020) authored-source Code-is-Law invariants:
 *   ES2025 `Iterator.from`, `Set` self-algebra, `Array.fromAsync`,
 *   `Object`/`Map.groupBy` empty-input guards, discarded Web Stream / Blob /
 *   EventTarget statements, and `export default Infinity`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass51SourceInvariantRuleId =
  | 'no-iterator-from-empty-string'
  | 'no-iterator-from-empty-set'
  | 'no-iterator-from-empty-map'
  | 'no-set-issubsetof-self-ident'
  | 'no-set-issupersetof-self-ident'
  | 'no-set-difference-self-ident'
  | 'no-set-union-intersection-self-ident'
  | 'no-set-isdisjointfrom-self-ident'
  | 'no-array-from-async-empty-set'
  | 'no-array-from-async-empty-map'
  | 'no-object-groupby-empty-string'
  | 'no-map-groupby-empty-string'
  | 'no-object-groupby-empty-set'
  | 'no-map-groupby-empty-set'
  | 'no-unused-new-blob-statement'
  | 'no-unused-new-readable-stream-stmt'
  | 'no-unused-new-writable-stream-stmt'
  | 'no-unused-new-transform-stream-stmt'
  | 'no-unused-new-event-target-stmt'
  | 'no-export-default-infinity'

export interface Pass51SourceInvariantRule {
  readonly id: Pass51SourceInvariantRuleId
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

function defPass51Rule(
  id: Pass51SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
): Pass51SourceInvariantRule {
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
    autoFixable: false,
    fileFilter: undefined,
  }
}

export const PASS51_SOURCE_INVARIANT_RULES: readonly Pass51SourceInvariantRule[] =
  [
    defPass51Rule(
      'no-iterator-from-empty-string',
      'v8-perf',
      /\bIterator\.from\s*\(\s*['"]['"]\s*\)/u,
      "Avoid allocating a dead empty iterator via `Iterator.from('')`.",
      'code-with-strings',
    ),
    defPass51Rule(
      'no-iterator-from-empty-set',
      'v8-perf',
      /\bIterator\.from\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      'Avoid allocating a dead empty iterator via `Iterator.from(new Set())`.',
    ),
    defPass51Rule(
      'no-iterator-from-empty-map',
      'v8-perf',
      /\bIterator\.from\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/u,
      'Avoid allocating a dead empty iterator via `Iterator.from(new Map())`.',
    ),
    defPass51Rule(
      'no-set-issubsetof-self-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\.isSubsetOf\s*\(\s*\1\s*\)/u,
      '`s.isSubsetOf(s)` comparing a Set to itself always returns `true`.',
    ),
    defPass51Rule(
      'no-set-issupersetof-self-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\.isSupersetOf\s*\(\s*\1\s*\)/u,
      '`s.isSupersetOf(s)` comparing a Set to itself always returns `true`.',
    ),
    defPass51Rule(
      'no-set-difference-self-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\.(?:difference|symmetricDifference)\s*\(\s*\1\s*\)/u,
      '`s.difference(s)` and `s.symmetricDifference(s)` always yield an empty Set.',
    ),
    defPass51Rule(
      'no-set-union-intersection-self-ident',
      'v8-perf',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\.(?:union|intersection)\s*\(\s*\1\s*\)/u,
      '`s.union(s)` / `s.intersection(s)` with identical operands is a redundant copy.',
    ),
    defPass51Rule(
      'no-set-isdisjointfrom-self-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\.isDisjointFrom\s*\(\s*\1\s*\)/u,
      '`s.isDisjointFrom(s)` is equivalent to `s.size === 0`.',
    ),
    defPass51Rule(
      'no-array-from-async-empty-set',
      'v8-perf',
      /\bArray\.fromAsync\s*\(\s*new\s+Set\s*\(\s*\)\s*\)/u,
      '`Array.fromAsync(new Set())` always resolves to `[]`.',
    ),
    defPass51Rule(
      'no-array-from-async-empty-map',
      'v8-perf',
      /\bArray\.fromAsync\s*\(\s*new\s+Map\s*\(\s*\)\s*\)/u,
      '`Array.fromAsync(new Map())` always resolves to `[]`.',
    ),
    defPass51Rule(
      'no-object-groupby-empty-string',
      'v8-perf',
      /\bObject\.groupBy\s*\(\s*['"]['"]\s*,/u,
      "`Object.groupBy('', fn)` always returns `{ __proto__: null }`.",
      'code-with-strings',
    ),
    defPass51Rule(
      'no-map-groupby-empty-string',
      'v8-perf',
      /\bMap\.groupBy\s*\(\s*['"]['"]\s*,/u,
      "`Map.groupBy('', fn)` always returns an empty `Map`.",
      'code-with-strings',
    ),
    defPass51Rule(
      'no-object-groupby-empty-set',
      'v8-perf',
      /\bObject\.groupBy\s*\(\s*new\s+Set\s*\(\s*\)\s*,/u,
      '`Object.groupBy(new Set(), fn)` always returns `{ __proto__: null }`.',
    ),
    defPass51Rule(
      'no-map-groupby-empty-set',
      'v8-perf',
      /\bMap\.groupBy\s*\(\s*new\s+Set\s*\(\s*\)\s*,/u,
      '`Map.groupBy(new Set(), fn)` always returns an empty `Map`.',
    ),
    defPass51Rule(
      'no-unused-new-blob-statement',
      'v8-perf',
      /^[ \t]*new\s+Blob\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new Blob()` allocation statement.',
    ),
    defPass51Rule(
      'no-unused-new-readable-stream-stmt',
      'v8-perf',
      /^[ \t]*new\s+ReadableStream\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new ReadableStream()` allocation statement.',
    ),
    defPass51Rule(
      'no-unused-new-writable-stream-stmt',
      'v8-perf',
      /^[ \t]*new\s+WritableStream\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new WritableStream()` allocation statement.',
    ),
    defPass51Rule(
      'no-unused-new-transform-stream-stmt',
      'v8-perf',
      /^[ \t]*new\s+TransformStream\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new TransformStream()` allocation statement.',
    ),
    defPass51Rule(
      'no-unused-new-event-target-stmt',
      'v8-perf',
      /^[ \t]*new\s+EventTarget\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new EventTarget()` allocation statement.',
    ),
    defPass51Rule(
      'no-export-default-infinity',
      'esm',
      /\bexport\s+default\s+-?Infinity\b/u,
      'Avoid exporting `export default Infinity`; export named symbols instead.',
    ),
  ] as const

export const PASS51_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass51SourceInvariantRuleId, string>
> = Object.freeze({
  'no-iterator-from-empty-string':
    "Eliminates dead `Iterator.from('')` empty iterator allocations",
  'no-iterator-from-empty-set':
    'Eliminates dead `Iterator.from(new Set())` empty iterator allocations',
  'no-iterator-from-empty-map':
    'Eliminates dead `Iterator.from(new Map())` empty iterator allocations',
  'no-set-issubsetof-self-ident':
    'Catches tautological `s.isSubsetOf(s)` self-checks',
  'no-set-issupersetof-self-ident':
    'Catches tautological `s.isSupersetOf(s)` self-checks',
  'no-set-difference-self-ident':
    'Catches always-empty `s.difference(s)` / `symmetricDifference(s)` calls',
  'no-set-union-intersection-self-ident':
    'Eliminates redundant `s.union(s)` / `s.intersection(s)` self-copies',
  'no-set-isdisjointfrom-self-ident':
    'Simplifies obscure `s.isDisjointFrom(s)` to `s.size === 0`',
  'no-array-from-async-empty-set':
    'Eliminates dead `Array.fromAsync(new Set())` allocations',
  'no-array-from-async-empty-map':
    'Eliminates dead `Array.fromAsync(new Map())` allocations',
  'no-object-groupby-empty-string':
    "Eliminates dead `Object.groupBy('', fn)` calls",
  'no-map-groupby-empty-string': "Eliminates dead `Map.groupBy('', fn)` calls",
  'no-object-groupby-empty-set':
    'Eliminates dead `Object.groupBy(new Set(), fn)` calls',
  'no-map-groupby-empty-set':
    'Eliminates dead `Map.groupBy(new Set(), fn)` calls',
  'no-unused-new-blob-statement':
    'Removes discarded `new Blob()` allocation statements',
  'no-unused-new-readable-stream-stmt':
    'Removes discarded `new ReadableStream()` allocation statements',
  'no-unused-new-writable-stream-stmt':
    'Removes discarded `new WritableStream()` allocation statements',
  'no-unused-new-transform-stream-stmt':
    'Removes discarded `new TransformStream()` allocation statements',
  'no-unused-new-event-target-stmt':
    'Removes discarded `new EventTarget()` allocation statements',
  'no-export-default-infinity':
    'Prevents meaningless `export default Infinity` module exports',
})
