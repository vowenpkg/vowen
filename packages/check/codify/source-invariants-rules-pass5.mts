/**
 * @file Pass 5 (Loops 81–100) authored-source Code-is-Law invariants:
 *   strict Error construction, dynamic code-eval lockdown, TypeScript
 *   type-stripping safety, explicit `node:` built-in imports, TLS verification,
 *   allocation-free array/string idioms, and control-flow safety.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass5SourceInvariantRuleId =
  | 'no-throw-error-without-new'
  | 'no-direct-eval'
  | 'no-new-function'
  | 'no-debugger-statement'
  | 'no-ts-ignore-nocheck'
  | 'no-const-enum'
  | 'no-ts-namespace'
  | 'no-triple-slash-ref'
  | 'no-unprefixed-node-builtin'
  | 'no-non-strict-assert-import'
  | 'no-fs-promises-dot'
  | 'no-tls-reject-unauthorized-false'
  | 'no-buffer-binary-encoding'
  | 'no-deprecated-url-resolve-format'
  | 'no-regexp-static-props'
  | 'no-array-from-map'
  | 'no-findindex-boolean'
  | 'no-bitwise-not-indexof'
  | 'no-charat-zero-or-slice-neg1'
  | 'no-unsafe-finally-or-rethrow'

export interface Pass5SourceInvariantRule {
  readonly id: Pass5SourceInvariantRuleId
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

function defPass5Rule(
  id: Pass5SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  fileFilter?: (relPath: string) => boolean,
): Pass5SourceInvariantRule {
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
    autoFixable,
    fileFilter,
  }
}

export const PASS5_SOURCE_INVARIANT_RULES: readonly Pass5SourceInvariantRule[] =
  [
    defPass5Rule(
      'no-throw-error-without-new',
      'error-hygiene',
      /\bthrow\s+(?:Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error\s*\(/u,
      'Construct thrown errors explicitly with `new` (`throw new Error(...)`).',
      'code',
      true,
    ),
    defPass5Rule(
      'no-direct-eval',
      'security',
      /(?<![\w.$])eval\s*\(/u,
      'Avoid direct `eval()` calls (code injection risk and V8 scope deoptimization).',
    ),
    defPass5Rule(
      'no-new-function',
      'security',
      /\bnew\s+Function\s*\(/u,
      'Avoid `new Function(...)` dynamic code generation in committed source.',
    ),
    defPass5Rule(
      'no-debugger-statement',
      'tooling',
      /^[ \t]*debugger\s*;?[ \t]*$/mu,
      'Remove committed `debugger` statements.',
      'code',
      true,
    ),
    defPass5Rule(
      'no-ts-ignore-nocheck',
      'type-safety',
      /@ts-(?:ignore|nocheck)\b/u,
      'Avoid `@ts-ignore`/`@ts-nocheck`; use `@ts-expect-error` with an explanation or fix the type.',
      'comments',
    ),
    defPass5Rule(
      'no-const-enum',
      'type-safety',
      /\bconst\s+enum\b/u,
      'Avoid `const enum` (incompatible with native Node type-stripping); use `as const` objects.',
    ),
    defPass5Rule(
      'no-ts-namespace',
      'type-safety',
      /^[ \t]*(?:export\s+)?namespace\s+[A-Za-z_$]/mu,
      'Avoid TypeScript `namespace` blocks (incompatible with native Node type-stripping); use ES modules.',
    ),
    defPass5Rule(
      'no-triple-slash-ref',
      'esm',
      /\/\/\/\s*<reference\b/u,
      'Avoid legacy triple-slash `/// <reference>` directives; use explicit ESM imports.',
      'comments',
    ),
    defPass5Rule(
      'no-unprefixed-node-builtin',
      'modern-node',
      /\bfrom\s+['"](?:(?:fs|path|os|crypto|child_process|url|util|stream|http|https|net|tls|dns|zlib|events|buffer|timers|worker_threads|perf_hooks|readline|module|v8|vm|tty|inspector|async_hooks)(?:\/[a-z]+)?|assert\/strict)['"]/u,
      'Prefix Node built-in imports with `node:` (e.g. `node:fs`, `node:path`) to prevent package shadowing.',
      'code-with-strings',
      true,
    ),
    defPass5Rule(
      'no-non-strict-assert-import',
      'error-hygiene',
      /\bfrom\s+['"](?:node:)?assert['"]/u,
      'Import `node:assert/strict` instead of legacy non-strict `node:assert`.',
      'code-with-strings',
      true,
    ),
    defPass5Rule(
      'no-fs-promises-dot',
      'modern-node',
      /\bfs\.promises\b/u,
      'Import async filesystem helpers directly from `node:fs/promises` instead of `fs.promises`.',
    ),
    defPass5Rule(
      'no-tls-reject-unauthorized-false',
      'security',
      /\brejectUnauthorized\s*:\s*false\b|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/u,
      'Do not disable TLS certificate verification (`rejectUnauthorized: false` or `NODE_TLS_REJECT_UNAUTHORIZED=0`).',
      'code-with-strings',
    ),
    defPass5Rule(
      'no-buffer-binary-encoding',
      'modern-node',
      /\.(?:toString|write|from)\s*\([^)\n]*['"]binary['"]/u,
      "Avoid deprecated `'binary'` Buffer encoding alias; use `'latin1'`.",
      'code-with-strings',
    ),
    defPass5Rule(
      'no-deprecated-url-resolve-format',
      'security',
      /\burl\.(?:resolve|format)\s*\(/u,
      'Avoid legacy `url.resolve()`/`url.format()`; use the WHATWG `new URL()` API.',
    ),
    defPass5Rule(
      'no-regexp-static-props',
      'v8-perf',
      /\bRegExp\.(?:\$[1-9&`'+]|input|lastMatch|lastParen|leftContext|rightContext)\b/u,
      'Avoid deprecated global mutable `RegExp.$1..$9` / `RegExp.lastMatch` static properties; read the match array directly.',
    ),
    defPass5Rule(
      'no-array-from-map',
      'v8-perf',
      /\bArray\.from\s*\([^)\n]+\)\.map\s*\(/u,
      'Avoid double allocation in `Array.from(iter).map(fn)`; pass `fn` as the second argument `Array.from(iter, fn)` or use a pre-sized loop.',
    ),
    defPass5Rule(
      'no-findindex-boolean',
      'modern-node',
      /\.findIndex\s*\((?:[^()\n]|\([^()\n]*\))+\)\s*(?:[!=]==\s*-1|>=\s*0|<\s*0)/u,
      'Use `.some(...)` instead of `.findIndex(...) !== -1` / `=== -1` / `>= 0` / `< 0`.',
    ),
    defPass5Rule(
      'no-bitwise-not-indexof',
      'modern-node',
      /~[A-Za-z_$][\w$.]*\.indexOf\s*\(/u,
      'Replace cryptic bitwise `~x.indexOf(...)` membership checks with `.includes(...)`.',
    ),
    defPass5Rule(
      'no-charat-zero-or-slice-neg1',
      'modern-node',
      /\.charAt\s*\(\s*0\s*\)|\.slice\s*\(\s*-1\s*\)\s*\[\s*0\s*\]/u,
      'Use `str[0]` instead of `.charAt(0)` and `.at(-1)` instead of `.slice(-1)[0]`.',
    ),
    defPass5Rule(
      'no-unsafe-finally-or-rethrow',
      'error-hygiene',
      /\bfinally\s*\{[^}]*\b(?:return|throw|break|continue)\b|\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{\s*throw\s+\1\s*;?\s*\}/u,
      'Avoid `return`/`throw`/`break`/`continue` inside `finally` blocks and redundant `catch (e) { throw e }` wrappers.',
    ),
  ] as const

export const PASS5_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass5SourceInvariantRuleId, string>
> = Object.freeze({
  'no-throw-error-without-new':
    'Enforces explicit `new` construction on all thrown Error instances',
  'no-direct-eval':
    'Blocks arbitrary code execution and scope deoptimization from `eval()`',
  'no-new-function':
    'Blocks dynamic runtime code compilation via `new Function()`',
  'no-debugger-statement':
    'Prevents stray `debugger` breakpoints from halting execution or CI',
  'no-ts-ignore-nocheck':
    'Replaces blanket `@ts-ignore`/`@ts-nocheck` with checked `@ts-expect-error`',
  'no-const-enum':
    'Preserves native Node type-stripping compatibility by banning `const enum`',
  'no-ts-namespace':
    'Preserves native Node type-stripping compatibility by banning `namespace`',
  'no-triple-slash-ref':
    'Eliminates legacy `/// <reference>` directives in favor of ESM imports',
  'no-unprefixed-node-builtin':
    'Prevents npm package shadowing via explicit `node:` built-in specifiers',
  'no-non-strict-assert-import':
    'Enforces strict equality assertions via `node:assert/strict`',
  'no-fs-promises-dot':
    'Imports async filesystem APIs directly from `node:fs/promises`',
  'no-tls-reject-unauthorized-false':
    'Prevents disabling TLS certificate validation in network clients',
  'no-buffer-binary-encoding':
    "Replaces deprecated `'binary'` Buffer encoding with `'latin1'`",
  'no-deprecated-url-resolve-format':
    'Migrates legacy `url.resolve`/`url.format` calls to WHATWG `new URL()`',
  'no-regexp-static-props':
    'Eliminates global mutable `RegExp.$1..$9` state leaks and slow paths',
  'no-array-from-map':
    'Eliminates double array allocations in `Array.from(...).map(...)`',
  'no-findindex-boolean':
    'Simplifies `.findIndex(...) !== -1` existence checks to `.some(...)`',
  'no-bitwise-not-indexof':
    'Replaces cryptic `~x.indexOf(...)` truthiness hacks with `.includes()`',
  'no-charat-zero-or-slice-neg1':
    'Uses direct `[0]` / `.at(-1)` indexing over `.charAt(0)` and `.slice(-1)[0]`',
  'no-unsafe-finally-or-rethrow':
    'Prevents control-flow hijacking in `finally` and redundant `catch` rethrows',
})
