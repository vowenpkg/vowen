/**
 * @file Pass 31 (Loops 601–620) authored-source Code-is-Law invariants:
 *   Promise.withResolvers/Promise.try/async-IIFE hygiene, unused Set/Map
 *   statements, Error/JSON crash guards, constant-condition branches, and
 *   empty/infinite loop & export guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass31SourceInvariantRuleId =
  | 'no-promise-with-resolvers-unused'
  | 'no-promise-try-empty-call'
  | 'no-async-iife-empty-body'
  | 'no-unused-new-set-statement'
  | 'no-unused-new-map-statement'
  | 'no-throw-array-literal'
  | 'no-throw-regex-literal'
  | 'no-error-cause-null-literal'
  | 'no-error-capture-stack-trace-empty'
  | 'no-json-stringify-zero-space'
  | 'no-json-stringify-empty-string-space'
  | 'no-json-stringify-empty-call'
  | 'no-json-parse-empty-call'
  | 'no-console-info-empty-call'
  | 'no-if-false-literal-branch'
  | 'no-if-true-literal-branch'
  | 'no-while-false-literal-loop'
  | 'no-for-infinite-empty-block'
  | 'no-for-of-empty-array-literal'
  | 'no-export-default-undefined'

export interface Pass31SourceInvariantRule {
  readonly id: Pass31SourceInvariantRuleId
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

function defPass31Rule(
  id: Pass31SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
): Pass31SourceInvariantRule {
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

export const PASS31_SOURCE_INVARIANT_RULES: readonly Pass31SourceInvariantRule[] =
  [
    defPass31Rule(
      'no-promise-with-resolvers-unused',
      'v8-perf',
      /^[ \t]*Promise\.withResolvers\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Discarded `Promise.withResolvers()` allocates an unresolved Promise and closures for nothing.',
    ),
    defPass31Rule(
      'no-promise-try-empty-call',
      'error-hygiene',
      /\bPromise\.try\s*\(\s*\)/u,
      '`Promise.try()` without a callback function always rejects with `TypeError`.',
    ),
    defPass31Rule(
      'no-async-iife-empty-body',
      'v8-perf',
      /\(\s*async\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)\s*\(\s*\)/u,
      'Remove dead empty `(async () => {})()` immediately-invoked async function.',
    ),
    defPass31Rule(
      'no-unused-new-set-statement',
      'v8-perf',
      /^[ \t]*new\s+Set\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new Set()` allocation statement.',
    ),
    defPass31Rule(
      'no-unused-new-map-statement',
      'v8-perf',
      /^[ \t]*new\s+Map\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new Map()` allocation statement.',
    ),
    defPass31Rule(
      'no-throw-array-literal',
      'error-hygiene',
      /\bthrow\s+\[/u,
      'Do not throw an array literal; throw an `Error` or `AggregateError` instance.',
    ),
    defPass31Rule(
      'no-throw-regex-literal',
      'error-hygiene',
      /\bthrow\s+\/[^/\n]+\//u,
      'Do not throw a RegExp literal; throw an `Error` instance.',
      'source',
    ),
    defPass31Rule(
      'no-error-cause-null-literal',
      'error-hygiene',
      /\bnew\s+(?:Type|Range|Syntax|Reference)?Error\s*\([^,\n]+,\s*\{\s*cause\s*:\s*null\s*\}\s*\)/u,
      'Omit `{ cause: null }` or pass the actual underlying `Error` cause.',
      'code-with-strings',
    ),
    defPass31Rule(
      'no-error-capture-stack-trace-empty',
      'error-hygiene',
      /\bError\.captureStackTrace\s*\(\s*\)/u,
      '`Error.captureStackTrace()` requires a target object argument (throws `TypeError`).',
    ),
    defPass31Rule(
      'no-json-stringify-zero-space',
      'v8-perf',
      /\bJSON\.stringify\s*\([^,\n]+,[^,\n]+,\s*0\s*\)/u,
      '`JSON.stringify(val, replacer, 0)` adds no indentation; omit the `0` space argument.',
    ),
    defPass31Rule(
      'no-json-stringify-empty-string-space',
      'v8-perf',
      /\bJSON\.stringify\s*\([^,\n]+,[^,\n]+,\s*['"]['"]\s*\)/u,
      "`JSON.stringify(val, replacer, '')` adds no indentation; omit the empty space argument.",
      'code-with-strings',
    ),
    defPass31Rule(
      'no-json-stringify-empty-call',
      'error-hygiene',
      /\bJSON\.stringify\s*\(\s*\)/u,
      '`JSON.stringify()` with no arguments always returns `undefined`.',
    ),
    defPass31Rule(
      'no-json-parse-empty-call',
      'error-hygiene',
      /\bJSON\.parse\s*\(\s*\)/u,
      '`JSON.parse()` with no arguments always throws `SyntaxError`.',
    ),
    defPass31Rule(
      'no-console-info-empty-call',
      'tooling',
      /\bconsole\.info\s*\(\s*\)/u,
      'Pass a diagnostic message to `console.info(...)` instead of calling it with no arguments.',
    ),
    defPass31Rule(
      'no-if-false-literal-branch',
      'error-hygiene',
      /\bif\s*\(\s*false\s*\)\s*\{/u,
      'Remove unreachable `if (false) { ... }` dead code branch.',
    ),
    defPass31Rule(
      'no-if-true-literal-branch',
      'error-hygiene',
      /\bif\s*\(\s*true\s*\)\s*\{/u,
      'Remove tautological `if (true) { ... }` wrapper.',
    ),
    defPass31Rule(
      'no-while-false-literal-loop',
      'error-hygiene',
      /\bwhile\s*\(\s*false\s*\)\s*\{/u,
      'Remove unreachable `while (false) { ... }` dead loop.',
    ),
    defPass31Rule(
      'no-for-infinite-empty-block',
      'error-hygiene',
      /\bfor\s*\(\s*;\s*;\s*\)\s*\{\s*\}/u,
      'Avoid CPU-burning infinite empty `for (;;) {}` loop.',
    ),
    defPass31Rule(
      'no-for-of-empty-array-literal',
      'error-hygiene',
      /\bfor\s*\(\s*(?:const|let)\s+[A-Za-z_$][\w$]*\s+of\s+\[\s*\]\s*\)/u,
      'Remove dead `for (... of [])` loop over an empty array literal.',
    ),
    defPass31Rule(
      'no-export-default-undefined',
      'esm',
      /\bexport\s+default\s+undefined\b/u,
      'Avoid exporting `export default undefined`; export named symbols or remove the empty module.',
    ),
  ] as const

export const PASS31_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass31SourceInvariantRuleId, string>
> = Object.freeze({
  'no-promise-with-resolvers-unused':
    'Prevents discarded `Promise.withResolvers()` allocations',
  'no-promise-try-empty-call':
    'Prevents guaranteed `TypeError` rejection from `Promise.try()`',
  'no-async-iife-empty-body':
    'Removes dead empty `(async () => {})()` async IIFEs',
  'no-unused-new-set-statement':
    'Removes discarded `new Set()` allocation statements',
  'no-unused-new-map-statement':
    'Removes discarded `new Map()` allocation statements',
  'no-throw-array-literal': 'Preserves stack traces by banning `throw [...]`',
  'no-throw-regex-literal': 'Preserves stack traces by banning `throw /.../`',
  'no-error-cause-null-literal':
    'Avoids meaningless `{ cause: null }` options on `Error` instances',
  'no-error-capture-stack-trace-empty':
    'Prevents `TypeError` from calling `Error.captureStackTrace()` with no target',
  'no-json-stringify-zero-space':
    'Removes no-op `0` indentation arguments in `JSON.stringify()`',
  'no-json-stringify-empty-string-space':
    "Removes no-op `''` indentation arguments in `JSON.stringify()`",
  'no-json-stringify-empty-call':
    'Prevents constant-undefined `JSON.stringify()` calls',
  'no-json-parse-empty-call':
    'Prevents guaranteed `SyntaxError` from `JSON.parse()`',
  'no-console-info-empty-call':
    'Ensures `console.info()` calls always carry diagnostic context',
  'no-if-false-literal-branch': 'Eliminates dead `if (false)` branches',
  'no-if-true-literal-branch':
    'Eliminates redundant `if (true)` branch wrappers',
  'no-while-false-literal-loop': 'Eliminates dead `while (false)` loops',
  'no-for-infinite-empty-block':
    'Prevents CPU-burning empty infinite `for (;;) {}` loops',
  'no-for-of-empty-array-literal': 'Eliminates dead `for (... of [])` loops',
  'no-export-default-undefined':
    'Prevents meaningless `export default undefined` module exports',
})
