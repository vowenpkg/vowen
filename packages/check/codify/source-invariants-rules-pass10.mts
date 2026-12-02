/**
 * @file Pass 10 (Loops 181–200) authored-source Code-is-Law invariants:
 *   inline object Array<T> hygiene, NaN/boolean/empty-collection traps,
 *   empty Error/Promise/String guards, module/process/Buffer immutability,
 *   and legacy browser/Intl/RegExp API lockdown.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass10SourceInvariantRuleId =
  | 'no-array-type-object-brackets'
  | 'no-object-is-nan'
  | 'no-redundant-double-not-boolean-literal'
  | 'no-array-from-empty-literal'
  | 'no-number-tofixed-negative'
  | 'no-array-join-undefined'
  | 'no-string-empty-predicate-check'
  | 'no-string-replace-all-empty-search'
  | 'no-new-error-empty-message'
  | 'no-empty-promise-combinator'
  | 'no-weak-collection-empty-array'
  | 'no-deprecated-module-internals'
  | 'no-deprecated-process-main-module'
  | 'no-buffer-pool-size-mutation'
  | 'no-deprecated-console-nonstandard'
  | 'no-deprecated-dom-or-window-legacy'
  | 'no-deprecated-intl-or-regexp-compile'
  | 'no-ts-declare-global-or-reflect-metadata'
  | 'no-redundant-slice-infinity-or-concat-call'
  | 'no-object-assign-empty-noop'

export interface Pass10SourceInvariantRule {
  readonly id: Pass10SourceInvariantRuleId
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

function defPass10Rule(
  id: Pass10SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass10SourceInvariantRule {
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

export const PASS10_SOURCE_INVARIANT_RULES: readonly Pass10SourceInvariantRule[] =
  [
    defPass10Rule(
      'no-array-type-object-brackets',
      'type-safety',
      /\{[^{}\n]+\}\[\]/u,
      'Use `Array<{ ... }>` instead of `{ ... }[]` for inline object element array types.',
      'code',
      true,
    ),
    defPass10Rule(
      'no-object-is-nan',
      'modern-node',
      /\bObject\.is\s*\(\s*[^,\n]+?,\s*NaN\s*\)/u,
      'Use `Number.isNaN(value)` instead of `Object.is(value, NaN)`.',
      'code',
      true,
    ),
    defPass10Rule(
      'no-redundant-double-not-boolean-literal',
      'modern-node',
      /!!\s*(?:true|false)\b/u,
      'Remove redundant double negation (`!!true` / `!!false`) on boolean literals.',
      'code',
      true,
    ),
    defPass10Rule(
      'no-array-from-empty-literal',
      'v8-perf',
      /\bArray\.from\s*\(\s*\[\s*\]\s*\)/u,
      'Use `[]` directly instead of `Array.from([])`.',
      'code',
      true,
    ),
    defPass10Rule(
      'no-number-tofixed-negative',
      'error-hygiene',
      /\.toFixed\s*\(\s*-\d+\s*\)/u,
      '`.toFixed()` with a negative digit count throws `RangeError` at runtime.',
    ),
    defPass10Rule(
      'no-array-join-undefined',
      'modern-node',
      /\.join\s*\(\s*undefined\s*\)/u,
      "Avoid `.join(undefined)`; pass `','` explicitly or omit the argument.",
    ),
    defPass10Rule(
      'no-string-empty-predicate-check',
      'error-hygiene',
      /\.(?:startsWith|endsWith|includes)\s*\(\s*['"]['"]\s*\)/u,
      "`.startsWith('')`, `.endsWith('')`, and `.includes('')` are always true.",
      'code-with-strings',
    ),
    defPass10Rule(
      'no-string-replace-all-empty-search',
      'error-hygiene',
      /\.replaceAll\s*\(\s*['"]['"]\s*,/u,
      "Avoid `.replaceAll('', replacement)` which inserts between every UTF-16 code unit.",
      'code-with-strings',
    ),
    defPass10Rule(
      'no-new-error-empty-message',
      'error-hygiene',
      /\bnew\s+(?:Type|Range|Syntax|Reference)?Error\s*\(\s*(?:['"]['"]\s*)?\)/u,
      'Pass a descriptive message when constructing an `Error` instance.',
      'code-with-strings',
    ),
    defPass10Rule(
      'no-empty-promise-combinator',
      'error-hygiene',
      /\bPromise\.(?:any|allSettled)\s*\(\s*\[\s*\]\s*\)/u,
      '`Promise.any([])` immediately rejects with `AggregateError` and `Promise.allSettled([])` is a no-op.',
    ),
    defPass10Rule(
      'no-weak-collection-empty-array',
      'v8-perf',
      /\bnew\s+Weak(?:Map|Set)\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new WeakMap()` / `new WeakSet()` instead of passing an empty `[]`.',
    ),
    defPass10Rule(
      'no-deprecated-module-internals',
      'security',
      /\brequire\.extensions\b|\bModule\._(?:extensions|resolveFilename)\b/u,
      'Avoid deprecated `require.extensions` and private `Module._extensions`/`Module._resolveFilename` hooks.',
    ),
    defPass10Rule(
      'no-deprecated-process-main-module',
      'esm',
      /\bprocess\.mainModule\b|\brequire\.main\b/u,
      'Deprecated `process.mainModule` and CJS `require.main` are unavailable in ESM; use `import.meta.url`.',
    ),
    defPass10Rule(
      'no-buffer-pool-size-mutation',
      'immutability',
      /\bBuffer\.poolSize\s*=/u,
      'Do not mutate global `Buffer.poolSize` shared across the Node process.',
    ),
    defPass10Rule(
      'no-deprecated-console-nonstandard',
      'tooling',
      /\bconsole\.(?:profile|profileEnd|timeStamp|countReset)\s*\(/u,
      'Remove non-standard `console.profile`/`timeStamp`/`countReset` calls from authored source.',
    ),
    defPass10Rule(
      'no-deprecated-dom-or-window-legacy',
      'security',
      /\bdocument\.execCommand\s*\(|\bwindow\.(?:event|escape|unescape|execScript)\b/u,
      'Avoid obsolete `document.execCommand()` and legacy `window.event`/`execScript` globals.',
    ),
    defPass10Rule(
      'no-deprecated-intl-or-regexp-compile',
      'modern-node',
      /\bIntl\.v8BreakIterator\b|\.compile\s*\(\s*['"]/u,
      'Avoid removed `Intl.v8BreakIterator` (use `Intl.Segmenter`) and deprecated `RegExp.prototype.compile()`.',
      'code-with-strings',
    ),
    defPass10Rule(
      'no-ts-declare-global-or-reflect-metadata',
      'type-safety',
      /\bdeclare\s+global\s*\{|\bReflect\.defineMetadata\s*\(/u,
      'Avoid ambient `declare global {}` augmentation and non-standard `Reflect.defineMetadata()`.',
    ),
    defPass10Rule(
      'no-redundant-slice-infinity-or-concat-call',
      'v8-perf',
      /\.slice\s*\(\s*0\s*,\s*Infinity\s*\)|\bString\.prototype\.concat\.call\s*\(/u,
      'Replace `.slice(0, Infinity)` / `String.prototype.concat.call(...)` with `[...arr]` or template literals.',
    ),
    defPass10Rule(
      'no-object-assign-empty-noop',
      'v8-perf',
      /\bObject\.assign\s*\(\s*\{\s*\}\s*\)|\.getTime\s*\(\s*\)\s*-\s*0\b/u,
      'Remove no-op `Object.assign({})` and `.getTime() - 0` expressions.',
    ),
  ] as const

export const PASS10_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass10SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-type-object-brackets':
    'Enforces readable `Array<{ ... }>` syntax for inline object array types',
  'no-object-is-nan':
    'Uses clearer `Number.isNaN()` instead of `Object.is(x, NaN)`',
  'no-redundant-double-not-boolean-literal':
    'Removes redundant `!!true` / `!!false` casts on boolean literals',
  'no-array-from-empty-literal':
    'Replaces `Array.from([])` call overhead with literal `[]`',
  'no-number-tofixed-negative':
    'Prevents runtime `RangeError` from negative `.toFixed(-n)` arguments',
  'no-array-join-undefined':
    'Eliminates ambiguous `.join(undefined)` comma-default calls',
  'no-string-empty-predicate-check':
    'Catches always-true empty string checks in `.startsWith`/`.endsWith`/`.includes`',
  'no-string-replace-all-empty-search':
    'Prevents surprising code-unit insertion from `.replaceAll("", x)`',
  'no-new-error-empty-message':
    'Ensures thrown `Error` instances always carry diagnostic messages',
  'no-empty-promise-combinator':
    'Catches immediately-rejecting `Promise.any([])` and no-op `Promise.allSettled([])`',
  'no-weak-collection-empty-array':
    'Eliminates throwaway `[]` allocations in `new WeakMap([])` / `new WeakSet([])`',
  'no-deprecated-module-internals':
    'Blocks deprecated `require.extensions` and private `Module._*` hooks',
  'no-deprecated-process-main-module':
    'Replaces removed `process.mainModule` / `require.main` with ESM `import.meta.url`',
  'no-buffer-pool-size-mutation':
    'Prevents global cross-module mutation of `Buffer.poolSize`',
  'no-deprecated-console-nonstandard':
    'Removes non-standard `console.profile`/`timeStamp`/`countReset` calls',
  'no-deprecated-dom-or-window-legacy':
    'Blocks obsolete `document.execCommand()` and legacy `window.*` APIs',
  'no-deprecated-intl-or-regexp-compile':
    'Blocks removed `Intl.v8BreakIterator` and deprecated `RegExp.prototype.compile()`',
  'no-ts-declare-global-or-reflect-metadata':
    'Avoids ambient `declare global {}` pollution and `Reflect.defineMetadata()`',
  'no-redundant-slice-infinity-or-concat-call':
    'Replaces `.slice(0, Infinity)` and `String.prototype.concat.call` with modern idioms',
  'no-object-assign-empty-noop':
    'Removes no-op `Object.assign({})` and `.getTime() - 0` expressions',
})
