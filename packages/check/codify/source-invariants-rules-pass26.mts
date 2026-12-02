/**
 * @file Pass 26 (Loops 501–520) authored-source Code-is-Law invariants:
 *   async generator & Promise hygiene, Error/JSON crash guards, ESM specifier
 *   integrity, test-focus & V8-native syntax bans, and empty-block guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass26SourceInvariantRuleId =
  | 'no-async-generator-empty-body'
  | 'no-promise-all-map-empty-array'
  | 'no-promise-reject-promise-resolve'
  | 'no-new-error-undefined-message'
  | 'no-throw-symbol-call'
  | 'no-throw-arrow-function'
  | 'no-empty-constructor-body'
  | 'no-json-parse-empty-string'
  | 'no-json-parse-undefined-arg'
  | 'no-json-stringify-empty-replacer-array'
  | 'no-import-empty-specifier'
  | 'no-dynamic-import-empty-string'
  | 'no-export-star-from-self-dot'
  | 'no-test-only-in-source'
  | 'no-test-skip-in-source'
  | 'no-console-warn-error-empty-call'
  | 'no-oxlint-disable-without-rule'
  | 'no-v8-native-syntax-percent'
  | 'no-empty-while-block'
  | 'no-empty-do-while-loop'

export interface Pass26SourceInvariantRule {
  readonly id: Pass26SourceInvariantRuleId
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

function defPass26Rule(
  id: Pass26SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
): Pass26SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: target === 'comments',
    allowCommentInside: false,
    allowStringStart: false,
    autoFixable: false,
    fileFilter: undefined,
  }
}

export const PASS26_SOURCE_INVARIANT_RULES: readonly Pass26SourceInvariantRule[] =
  [
    defPass26Rule(
      'no-async-generator-empty-body',
      'v8-perf',
      /\basync\s+function\*\s+[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{\s*\}/u,
      'Remove empty `async function*` generator that never yields.',
    ),
    defPass26Rule(
      'no-promise-all-map-empty-array',
      'v8-perf',
      /\bPromise\.all\s*\(\s*\[\s*\]\.map\s*\(/u,
      '`Promise.all([].map(...))` always resolves immediately to `[]`.',
    ),
    defPass26Rule(
      'no-promise-reject-promise-resolve',
      'error-hygiene',
      /\bPromise\.reject\s*\(\s*Promise\.resolve\s*\(/u,
      'Do not reject a promise with another Promise; reject with an `Error` instance.',
    ),
    defPass26Rule(
      'no-new-error-undefined-message',
      'error-hygiene',
      /\bnew\s+(?:Type|Range|Syntax|Reference)?Error\s*\(\s*undefined\s*\)/u,
      'Pass a descriptive string message instead of `new Error(undefined)`.',
    ),
    defPass26Rule(
      'no-throw-symbol-call',
      'error-hygiene',
      /\bthrow\s+Symbol\s*\(/u,
      'Do not throw a `Symbol`; throw an `Error` instance to preserve stack traces.',
    ),
    defPass26Rule(
      'no-throw-arrow-function',
      'error-hygiene',
      /\bthrow\s+\(\s*\)\s*=>/u,
      'Do not throw a function expression; throw an `Error` instance.',
    ),
    defPass26Rule(
      'no-empty-constructor-body',
      'modern-node',
      /\bconstructor\s*\(\s*\)\s*\{\s*\}/u,
      'Remove redundant empty `constructor() {}` declaration.',
    ),
    defPass26Rule(
      'no-json-parse-empty-string',
      'error-hygiene',
      /\bJSON\.parse\s*\(\s*['"]['"]\s*\)/u,
      "`JSON.parse('')` always throws `SyntaxError` at runtime.",
      'code-with-strings',
    ),
    defPass26Rule(
      'no-json-parse-undefined-arg',
      'error-hygiene',
      /\bJSON\.parse\s*\(\s*undefined\s*\)/u,
      '`JSON.parse(undefined)` always throws `SyntaxError` at runtime.',
    ),
    defPass26Rule(
      'no-json-stringify-empty-replacer-array',
      'error-hygiene',
      /\bJSON\.stringify\s*\([^,\n]+,\s*\[\s*\]\s*[,)]/u,
      '`JSON.stringify(obj, [])` with an empty allowlist array strips every property and returns `{}`.',
    ),
    defPass26Rule(
      'no-import-empty-specifier',
      'esm',
      /\bfrom\s+['"]['"]/u,
      "Empty module specifier `from ''` always fails ESM resolution.",
      'code-with-strings',
    ),
    defPass26Rule(
      'no-dynamic-import-empty-string',
      'esm',
      /\bimport\s*\(\s*['"]['"]\s*\)/u,
      "Dynamic `import('')` always rejects with `ERR_MODULE_NOT_FOUND`.",
      'code-with-strings',
    ),
    defPass26Rule(
      'no-export-star-from-self-dot',
      'esm',
      /\bexport\s+\*\s+from\s+['"]\.\/?['"]/u,
      "Avoid circular `export * from '.'` self-re-export barrels.",
      'code-with-strings',
    ),
    defPass26Rule(
      'no-test-only-in-source',
      'tooling',
      /\b(?:test|it|describe)\.only\s*\(/u,
      'Remove `.only()` focused test calls from committed source.',
    ),
    defPass26Rule(
      'no-test-skip-in-source',
      'tooling',
      /\b(?:test|it|describe)\.skip\s*\(/u,
      'Remove `.skip()` disabled test calls from committed source.',
    ),
    defPass26Rule(
      'no-console-warn-error-empty-call',
      'tooling',
      /\bconsole\.warn\s*\(\s*\)|\bconsole\.error\s*\(\s*\)/u,
      'Pass a diagnostic message to `console.warn`/`console.error` instead of calling them with no arguments.',
    ),
    defPass26Rule(
      'no-oxlint-disable-without-rule',
      'tooling',
      /\/\/\s*oxlint-disable(?:-next-line)?[ \t]*$/mu,
      'Specify an explicit rule name and brief reason on `oxlint-disable-next-line` comments.',
      'comments',
    ),
    defPass26Rule(
      'no-v8-native-syntax-percent',
      'v8-perf',
      /%(?:OptimizeFunctionOnNextCall|NeverOptimizeFunction|HaveSameMap|DebugPrint|CollectGarbage)\s*\(/u,
      'Do not commit V8 `--allow-natives-syntax` `%...()` intrinsics in production source.',
    ),
    defPass26Rule(
      'no-empty-while-block',
      'error-hygiene',
      /\bwhile\s*\([^)\n]+\)\s*\{\s*\}/u,
      'Avoid empty busy-wait `while (...) {}` spin loops.',
    ),
    defPass26Rule(
      'no-empty-do-while-loop',
      'error-hygiene',
      /\bdo\s*\{\s*\}\s*while\s*\(/u,
      'Avoid empty busy-wait `do {} while (...)` spin loops.',
    ),
  ] as const

export const PASS26_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass26SourceInvariantRuleId, string>
> = Object.freeze({
  'no-async-generator-empty-body':
    'Removes dead empty `async function*` generators',
  'no-promise-all-map-empty-array':
    'Eliminates dead `Promise.all([].map(...))` allocations',
  'no-promise-reject-promise-resolve':
    'Ensures rejections carry `Error` instances instead of nested Promises',
  'no-new-error-undefined-message':
    'Ensures constructed `Error` instances carry real diagnostic messages',
  'no-throw-symbol-call':
    'Preserves stack traces by banning `throw Symbol(...)`',
  'no-throw-arrow-function':
    'Preserves stack traces by banning `throw () => ...`',
  'no-empty-constructor-body':
    'Removes redundant empty `constructor() {}` declarations',
  'no-json-parse-empty-string':
    "Prevents guaranteed `SyntaxError` from `JSON.parse('')`",
  'no-json-parse-undefined-arg':
    'Prevents guaranteed `SyntaxError` from `JSON.parse(undefined)`',
  'no-json-stringify-empty-replacer-array':
    'Prevents empty `{}` serialization bugs from `JSON.stringify(obj, [])`',
  'no-import-empty-specifier':
    "Prevents guaranteed ESM resolution errors from `from ''`",
  'no-dynamic-import-empty-string':
    "Prevents guaranteed module load failures from `import('')`",
  'no-export-star-from-self-dot':
    "Blocks circular `export * from '.'` self-barrels",
  'no-test-only-in-source':
    'Prevents focused `.only()` test hooks from silently skipping suites',
  'no-test-skip-in-source':
    'Prevents permanently skipped `.skip()` tests in source',
  'no-console-warn-error-empty-call':
    'Ensures `console.warn`/`console.error` calls always include context',
  'no-oxlint-disable-without-rule':
    'Requires explicit rule names on `oxlint-disable` directives',
  'no-v8-native-syntax-percent':
    'Prevents `--allow-natives-syntax` crashers in normal Node runs',
  'no-empty-while-block':
    'Prevents CPU-burning empty `while (...) {}` spin loops',
  'no-empty-do-while-loop':
    'Prevents CPU-burning empty `do {} while (...)` spin loops',
})
