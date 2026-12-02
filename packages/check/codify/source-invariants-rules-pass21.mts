/**
 * @file Pass 21 (Loops 401–420) authored-source Code-is-Law invariants:
 *   Promise/Async settlement hygiene, Error/AggregateError/JSON safety,
 *   modern Node 26 `with { type: 'json' }` import attributes, and legacy
 *   directive cleanup.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass21SourceInvariantRuleId =
  | 'no-promise-then-noop-callback'
  | 'no-promise-resolve-nested'
  | 'no-promise-then-empty-call'
  | 'no-promise-catch-empty-call'
  | 'no-promise-finally-empty-fn'
  | 'no-void-async-iife-unhandled'
  | 'no-new-aggregate-error-empty'
  | 'no-error-cause-explicit-undefined'
  | 'no-json-stringify-negative-space'
  | 'no-json-stringify-bigint-literal'
  | 'no-import-meta-url-concat-slash'
  | 'no-import-attributes-assert-keyword'
  | 'no-export-default-empty-anon-class'
  | 'no-console-time-log-stray'
  | 'no-console-dirxml-stray'
  | 'no-console-log-empty-call'
  | 'no-istanbul-ignore-comment'
  | 'no-eslint-env-global-comment'
  | 'no-flow-annotation-comment'
  | 'no-redundant-use-strict-in-esm'

export interface Pass21SourceInvariantRule {
  readonly id: Pass21SourceInvariantRuleId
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

const isMtsFile = (rel: string): boolean => rel.endsWith('.mts')

function defPass21Rule(
  id: Pass21SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  fileFilter?: (relPath: string) => boolean,
  allowStringStart = false,
): Pass21SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: target === 'comments',
    allowCommentInside: false,
    allowStringStart,
    autoFixable,
    fileFilter,
  }
}

export const PASS21_SOURCE_INVARIANT_RULES: readonly Pass21SourceInvariantRule[] =
  [
    defPass21Rule(
      'no-promise-then-noop-callback',
      'v8-perf',
      /\.then\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/u,
      'Remove no-op `.then(() => {})` handler (allocates an unnecessary Promise).',
    ),
    defPass21Rule(
      'no-promise-resolve-nested',
      'v8-perf',
      /\bPromise\.resolve\s*\(\s*Promise\.resolve\s*\(/u,
      'Remove redundant nested `Promise.resolve(Promise.resolve(...))`.',
    ),
    defPass21Rule(
      'no-promise-then-empty-call',
      'v8-perf',
      /\.then\s*\(\s*\)/u,
      'Remove no-op zero-argument `.then()` call.',
    ),
    defPass21Rule(
      'no-promise-catch-empty-call',
      'error-hygiene',
      /\.catch\s*\(\s*\)/u,
      'Zero-argument `.catch()` does not handle rejections; pass a handler or remove it.',
    ),
    defPass21Rule(
      'no-promise-finally-empty-fn',
      'v8-perf',
      /\.finally\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/u,
      'Remove no-op `.finally(() => {})` handler.',
    ),
    defPass21Rule(
      'no-void-async-iife-unhandled',
      'error-hygiene',
      /\bvoid\s+\(\s*async\s*\(/u,
      'Avoid fire-and-forget `void (async () => ...)` without explicit `.catch()` rejection handling.',
    ),
    defPass21Rule(
      'no-new-aggregate-error-empty',
      'error-hygiene',
      /\bnew\s+AggregateError\s*\(\s*\[\s*\]/u,
      'Do not throw `new AggregateError([])` with an empty errors list; use `new Error()`.',
    ),
    defPass21Rule(
      'no-error-cause-explicit-undefined',
      'error-hygiene',
      /\{\s*cause\s*:\s*undefined\s*\}/u,
      'Omit `{ cause: undefined }` when no underlying error cause is present.',
    ),
    defPass21Rule(
      'no-json-stringify-negative-space',
      'modern-node',
      /\bJSON\.stringify\s*\([^,\n]+,[^,\n]+,\s*-\d+\s*\)/u,
      'Negative `space` in `JSON.stringify()` is ignored; omit the argument for compact JSON.',
    ),
    defPass21Rule(
      'no-json-stringify-bigint-literal',
      'error-hygiene',
      /\bJSON\.stringify\s*\(\s*\d+n\s*\)/u,
      '`JSON.stringify()` on a `BigInt` throws `TypeError` at runtime; convert to string first.',
    ),
    defPass21Rule(
      'no-import-meta-url-concat-slash',
      'esm',
      /\bimport\.meta\.url\s*\+\s*['"]\//u,
      'Use `new URL(relPath, import.meta.url)` instead of concatenating strings onto `import.meta.url`.',
      'code-with-strings',
    ),
    defPass21Rule(
      'no-import-attributes-assert-keyword',
      'esm',
      /\bassert\s*\{\s*type\s*:/u,
      "Removed `assert { type: 'json' }` fails in Node 26; use `with { type: 'json' }`.",
      'code',
      true,
    ),
    defPass21Rule(
      'no-export-default-empty-anon-class',
      'tooling',
      /^[ \t]*export\s+default\s+class\s*\{\s*\}/mu,
      'Remove empty anonymous `export default class {}` stub.',
    ),
    defPass21Rule(
      'no-console-time-log-stray',
      'tooling',
      /\bconsole\.timeLog\s*\(/u,
      'Remove stray `console.timeLog()` timing diagnostics from authored source.',
    ),
    defPass21Rule(
      'no-console-dirxml-stray',
      'tooling',
      /\bconsole\.dirxml\s*\(/u,
      'Remove stray `console.dirxml()` diagnostic calls from authored source.',
    ),
    defPass21Rule(
      'no-console-log-empty-call',
      'tooling',
      /\bconsole\.log\s*\(\s*\)/u,
      'Remove empty `console.log()` calls; write explicit newline output via `process.stdout.write()` if needed.',
    ),
    defPass21Rule(
      'no-istanbul-ignore-comment',
      'tooling',
      /(?:\/\/|\/\*)\s*istanbul\s+ignore\b/u,
      'Avoid legacy `istanbul ignore` coverage suppression comments.',
      'comments',
    ),
    defPass21Rule(
      'no-eslint-env-global-comment',
      'tooling',
      /\/\*\s*(?:eslint-env|global\s+[A-Za-z_$])\b/u,
      'Remove obsolete `/* eslint-env */` and `/* global ... */` ESLint header comments.',
      'comments',
    ),
    defPass21Rule(
      'no-flow-annotation-comment',
      'tooling',
      /(?:\/\/|\/\*)\s*@flow\b/u,
      'Repository uses TypeScript, not Flow; remove `@flow` comments.',
      'comments',
    ),
    defPass21Rule(
      'no-redundant-use-strict-in-esm',
      'esm',
      /^[ \t]*['"]use strict['"]\s*;?[ \t]*$/mu,
      "ESM `.mts` modules are always strict; remove redundant `'use strict'` directive.",
      'code-with-strings',
      false,
      isMtsFile,
      true,
    ),
  ] as const

export const PASS21_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass21SourceInvariantRuleId, string>
> = Object.freeze({
  'no-promise-then-noop-callback':
    'Eliminates no-op `.then(() => {})` Promise allocations',
  'no-promise-resolve-nested':
    'Eliminates redundant nested `Promise.resolve(Promise.resolve(...))`',
  'no-promise-then-empty-call':
    'Eliminates no-op zero-argument `.then()` Promise allocations',
  'no-promise-catch-empty-call':
    'Catches ineffective zero-argument `.catch()` rejection handlers',
  'no-promise-finally-empty-fn':
    'Eliminates no-op `.finally(() => {})` Promise allocations',
  'no-void-async-iife-unhandled':
    'Prevents unhandled promise rejections from `void (async () => ...)`',
  'no-new-aggregate-error-empty':
    'Ensures `AggregateError` always wraps at least one real error',
  'no-error-cause-explicit-undefined':
    'Avoids attaching empty `{ cause: undefined }` properties on Errors',
  'no-json-stringify-negative-space':
    'Removes meaningless negative indentation counts in `JSON.stringify()`',
  'no-json-stringify-bigint-literal':
    'Prevents guaranteed `TypeError` from `JSON.stringify(1n)`',
  'no-import-meta-url-concat-slash':
    'Uses `new URL(rel, import.meta.url)` over fragile string concatenation',
  'no-import-attributes-assert-keyword':
    "Migrates removed `assert { type: 'json' }` to Node 26 `with { type: 'json' }`",
  'no-export-default-empty-anon-class':
    'Removes dead empty anonymous `export default class {}` stubs',
  'no-console-time-log-stray':
    'Removes stray `console.timeLog()` diagnostics from source',
  'no-console-dirxml-stray':
    'Removes stray `console.dirxml()` diagnostics from source',
  'no-console-log-empty-call':
    'Removes stray empty `console.log()` calls from source',
  'no-istanbul-ignore-comment':
    'Prevents legacy `istanbul ignore` coverage suppression comments',
  'no-eslint-env-global-comment':
    'Removes obsolete `/* eslint-env */` and `/* global */` ESLint comments',
  'no-flow-annotation-comment':
    'Removes obsolete `@flow` annotations from TypeScript source',
  'no-redundant-use-strict-in-esm':
    "Removes redundant `'use strict'` directives from native ESM `.mts` files",
})
