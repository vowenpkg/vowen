/**
 * @file Pass 46 (Loops 901–920) authored-source Code-is-Law invariants:
 *   non-function scheduler/Promise.try arguments, JSON non-finite/syntax-error
 *   literals, `RegExp.escape` non-string guards, dead falsy `if`/`while`
 *   branches, `throw <bigint>`, unused Web API statements, and `export default
 *   NaN`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass46SourceInvariantRuleId =
  | 'no-promise-try-non-function-literal'
  | 'no-queuemicrotask-non-function'
  | 'no-process-nexttick-non-function'
  | 'no-setimmediate-non-function'
  | 'no-json-stringify-nonfinite-literal'
  | 'no-json-parse-unclosed-bracket-literal'
  | 'no-regexp-escape-non-string-literal'
  | 'no-error-iserror-new-error'
  | 'no-if-zero-literal-branch'
  | 'no-if-empty-string-literal-branch'
  | 'no-if-null-undefined-literal-branch'
  | 'no-while-zero-literal-loop'
  | 'no-while-null-undefined-loop'
  | 'no-throw-bigint-literal'
  | 'no-unused-new-headers-statement'
  | 'no-unused-new-urlsearchparams-stmt'
  | 'no-unused-new-formdata-statement'
  | 'no-unused-new-textencoder-statement'
  | 'no-unused-new-textdecoder-statement'
  | 'no-export-default-nan'

export interface Pass46SourceInvariantRule {
  readonly id: Pass46SourceInvariantRuleId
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

function defPass46Rule(
  id: Pass46SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass46SourceInvariantRule {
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

export const PASS46_SOURCE_INVARIANT_RULES: readonly Pass46SourceInvariantRule[] =
  [
    defPass46Rule(
      'no-promise-try-non-function-literal',
      'error-hygiene',
      /\bPromise\.try\s*\(\s*(?:null|undefined|\d+|true|false|['"][^'"\n]*['"])\s*[,)]/u,
      '`Promise.try()` requires a callable function; passing a literal always rejects with `TypeError`.',
      'code-with-strings',
    ),
    defPass46Rule(
      'no-queuemicrotask-non-function',
      'error-hygiene',
      /\bqueueMicrotask\s*\(\s*(?:null|undefined|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`queueMicrotask()` requires a callback function (throws `TypeError` on literals).',
      'code-with-strings',
    ),
    defPass46Rule(
      'no-process-nexttick-non-function',
      'error-hygiene',
      /\bprocess\.nextTick\s*\(\s*(?:null|undefined|\d+|['"][^'"\n]*['"])\s*[,)]/u,
      '`process.nextTick()` requires a callback function (throws `TypeError` on literals).',
      'code-with-strings',
    ),
    defPass46Rule(
      'no-setimmediate-non-function',
      'error-hygiene',
      /\bsetImmediate\s*\(\s*(?:null|undefined|\d+|['"][^'"\n]*['"])\s*[,)]/u,
      '`setImmediate()` requires a callback function (throws `TypeError` on literals).',
      'code-with-strings',
    ),
    defPass46Rule(
      'no-json-stringify-nonfinite-literal',
      'v8-perf',
      /\bJSON\.stringify\s*\(\s*(?:NaN|-?Infinity)\s*\)/u,
      "`JSON.stringify(NaN)` / `JSON.stringify(Infinity)` always return `'null'`.",
      'code',
      true,
    ),
    defPass46Rule(
      'no-json-parse-unclosed-bracket-literal',
      'error-hygiene',
      /\bJSON\.parse\s*\(\s*['"](?:\{|\[|\}|\])['"]\s*\)/u,
      "`JSON.parse('{')` / `JSON.parse('[')` always throws `SyntaxError`.",
      'code-with-strings',
    ),
    defPass46Rule(
      'no-regexp-escape-non-string-literal',
      'error-hygiene',
      /\bRegExp\.escape\s*\(\s*(?:null|undefined|\d+|true|false)\s*\)/u,
      '`RegExp.escape()` throws `TypeError` when passed a non-string literal.',
    ),
    defPass46Rule(
      'no-error-iserror-new-error',
      'v8-perf',
      /\bError\.isError\s*\(\s*new\s+(?:Type|Range|Syntax|Reference)?Error\s*\(/u,
      '`Error.isError(new Error(...))` always returns `true`.',
    ),
    defPass46Rule(
      'no-if-zero-literal-branch',
      'error-hygiene',
      /\bif\s*\(\s*0\s*\)\s*\{/u,
      'Remove unreachable `if (0) { ... }` dead code branch.',
    ),
    defPass46Rule(
      'no-if-empty-string-literal-branch',
      'error-hygiene',
      /\bif\s*\(\s*['"]['"]\s*\)\s*\{/u,
      "Remove unreachable `if ('') { ... }` dead code branch.",
      'code-with-strings',
    ),
    defPass46Rule(
      'no-if-null-undefined-literal-branch',
      'error-hygiene',
      /\bif\s*\(\s*(?:null|undefined)\s*\)\s*\{/u,
      'Remove unreachable `if (null)` / `if (undefined)` dead code branch.',
    ),
    defPass46Rule(
      'no-while-zero-literal-loop',
      'error-hygiene',
      /\bwhile\s*\(\s*0\s*\)\s*\{/u,
      'Remove unreachable `while (0) { ... }` dead loop.',
    ),
    defPass46Rule(
      'no-while-null-undefined-loop',
      'error-hygiene',
      /\bwhile\s*\(\s*(?:null|undefined)\s*\)\s*\{/u,
      'Remove unreachable `while (null)` / `while (undefined)` dead loop.',
    ),
    defPass46Rule(
      'no-throw-bigint-literal',
      'error-hygiene',
      /\bthrow\s+\d+n\b/u,
      'Do not throw a BigInt literal; throw an `Error` instance to preserve stack traces.',
    ),
    defPass46Rule(
      'no-unused-new-headers-statement',
      'v8-perf',
      /^[ \t]*new\s+Headers\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new Headers()` allocation statement.',
    ),
    defPass46Rule(
      'no-unused-new-urlsearchparams-stmt',
      'v8-perf',
      /^[ \t]*new\s+URLSearchParams\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new URLSearchParams()` allocation statement.',
    ),
    defPass46Rule(
      'no-unused-new-formdata-statement',
      'v8-perf',
      /^[ \t]*new\s+FormData\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new FormData()` allocation statement.',
    ),
    defPass46Rule(
      'no-unused-new-textencoder-statement',
      'v8-perf',
      /^[ \t]*new\s+TextEncoder\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new TextEncoder()` allocation statement.',
    ),
    defPass46Rule(
      'no-unused-new-textdecoder-statement',
      'v8-perf',
      /^[ \t]*new\s+TextDecoder\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Remove discarded `new TextDecoder()` allocation statement.',
    ),
    defPass46Rule(
      'no-export-default-nan',
      'esm',
      /\bexport\s+default\s+NaN\b/u,
      'Avoid exporting `export default NaN`; export named symbols instead.',
    ),
  ] as const

export const PASS46_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass46SourceInvariantRuleId, string>
> = Object.freeze({
  'no-promise-try-non-function-literal':
    'Prevents guaranteed `TypeError` rejection from `Promise.try(<literal>)`',
  'no-queuemicrotask-non-function':
    'Prevents `TypeError` from passing non-functions to `queueMicrotask()`',
  'no-process-nexttick-non-function':
    'Prevents `TypeError` from passing non-functions to `process.nextTick()`',
  'no-setimmediate-non-function':
    'Prevents `TypeError` from passing non-functions to `setImmediate()`',
  'no-json-stringify-nonfinite-literal':
    "Replaces constant `JSON.stringify(NaN|Infinity)` with `'null'`",
  'no-json-parse-unclosed-bracket-literal':
    "Prevents guaranteed `SyntaxError` from `JSON.parse('{'|'['|'}'|']')`",
  'no-regexp-escape-non-string-literal':
    'Prevents `TypeError` from non-string literals in `RegExp.escape()`',
  'no-error-iserror-new-error':
    'Eliminates tautological `Error.isError(new Error(...))` checks',
  'no-if-zero-literal-branch': 'Eliminates dead `if (0)` branches',
  'no-if-empty-string-literal-branch': "Eliminates dead `if ('')` branches",
  'no-if-null-undefined-literal-branch':
    'Eliminates dead `if (null|undefined)` branches',
  'no-while-zero-literal-loop': 'Eliminates dead `while (0)` loops',
  'no-while-null-undefined-loop':
    'Eliminates dead `while (null|undefined)` loops',
  'no-throw-bigint-literal':
    'Preserves stack traces by banning `throw <bigint>`',
  'no-unused-new-headers-statement':
    'Removes discarded `new Headers()` allocation statements',
  'no-unused-new-urlsearchparams-stmt':
    'Removes discarded `new URLSearchParams()` allocation statements',
  'no-unused-new-formdata-statement':
    'Removes discarded `new FormData()` allocation statements',
  'no-unused-new-textencoder-statement':
    'Removes discarded `new TextEncoder()` allocation statements',
  'no-unused-new-textdecoder-statement':
    'Removes discarded `new TextDecoder()` allocation statements',
  'no-export-default-nan':
    'Prevents meaningless `export default NaN` module exports',
})
