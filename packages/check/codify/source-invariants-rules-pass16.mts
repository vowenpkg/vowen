/**
 * @file Pass 16 (Loops 301–320) authored-source Code-is-Law invariants:
 *   async/Promise microtask hygiene, structured Error handling, ESM module
 *   discipline, and clean repository tooling directives.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass16SourceInvariantRuleId =
  | 'no-await-non-async-literal'
  | 'no-double-await'
  | 'no-promise-allsettled-single'
  | 'no-promise-resolve-empty-then'
  | 'no-new-promise-noop-executor'
  | 'no-throw-void-expression'
  | 'no-throw-plain-object-literal'
  | 'no-catch-binding-reassign'
  | 'no-boolean-return-if-else'
  | 'no-import-self-dot'
  | 'no-import-node-modules-path'
  | 'no-empty-export-braces'
  | 'no-cjs-module-exports-in-mts'
  | 'no-console-group-calls'
  | 'no-console-count-call'
  | 'no-global-alert-prompt'
  | 'no-nocommit-comment-marker'
  | 'no-foreign-linter-directive'
  | 'no-prettier-ignore-directive'
  | 'no-empty-loop-semicolon'

export interface Pass16SourceInvariantRule {
  readonly id: Pass16SourceInvariantRuleId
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

function defPass16Rule(
  id: Pass16SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  fileFilter?: (relPath: string) => boolean,
): Pass16SourceInvariantRule {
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

export const PASS16_SOURCE_INVARIANT_RULES: readonly Pass16SourceInvariantRule[] =
  [
    defPass16Rule(
      'no-await-non-async-literal',
      'v8-perf',
      /\bawait\s+(?:['"][^'"\n]*['"]|\d+|true|false|null|undefined)\b/u,
      'Avoid `await` on non-thenable primitive literals (creates an unnecessary microtask tick).',
      'code-with-strings',
      true,
    ),
    defPass16Rule(
      'no-double-await',
      'v8-perf',
      /\bawait\s+await\b/u,
      'Remove redundant `await await` (a single `await` already unwraps nested Promises).',
      'code',
      true,
    ),
    defPass16Rule(
      'no-promise-allsettled-single',
      'v8-perf',
      /\bPromise\.allSettled\s*\(\s*\[\s*[^,\]]+\s*\]\s*\)/u,
      'Avoid wrapping a single promise in `Promise.allSettled([p])`; await it directly with `try`/`catch`.',
    ),
    defPass16Rule(
      'no-promise-resolve-empty-then',
      'v8-perf',
      /\bPromise\.resolve\s*\(\s*\)\.then\s*\(/u,
      'Use `queueMicrotask()` or an `async` function instead of `Promise.resolve().then(...)`.',
    ),
    defPass16Rule(
      'no-new-promise-noop-executor',
      'error-hygiene',
      /\bnew\s+Promise\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/u,
      'Never-settling `new Promise(() => {})` leaks memory and hangs pending awaits.',
    ),
    defPass16Rule(
      'no-throw-void-expression',
      'error-hygiene',
      /\bthrow\s+void\b/u,
      'Do not `throw void ...`; throw a descriptive `Error` instance.',
    ),
    defPass16Rule(
      'no-throw-plain-object-literal',
      'error-hygiene',
      /\bthrow\s+\{/u,
      'Throw an `Error` instance instead of a plain object literal to preserve stack traces.',
    ),
    defPass16Rule(
      'no-catch-binding-reassign',
      'error-hygiene',
      /\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{\s*\1\s*=/u,
      'Do not reassign the `catch` error parameter; create a new local variable instead.',
    ),
    defPass16Rule(
      'no-boolean-return-if-else',
      'modern-node',
      /\bif\s*\([^)\n]+\)\s*\{\s*return\s+true\s*;?\s*\}\s*else\s*\{\s*return\s+false\s*;?\s*\}/u,
      'Return the boolean condition directly instead of `if (cond) { return true } else { return false }`.',
    ),
    defPass16Rule(
      'no-import-self-dot',
      'esm',
      /\bfrom\s+['"]\.\/?['"]/u,
      "Avoid ambiguous directory self-imports (`from '.'` / `from './'`); import an explicit module file.",
      'code-with-strings',
    ),
    defPass16Rule(
      'no-import-node-modules-path',
      'esm',
      /\bfrom\s+['"][^'"]*node_modules\//u,
      'Never import directly through a `node_modules/` path; import the package specifier instead.',
      'code-with-strings',
    ),
    defPass16Rule(
      'no-empty-export-braces',
      'esm',
      /^[ \t]*export\s+\{\s*\}\s*;?[ \t]*$/mu,
      'Remove unnecessary empty `export {}` shim statements in ESM modules.',
    ),
    defPass16Rule(
      'no-cjs-module-exports-in-mts',
      'esm',
      /\bmodule\.exports\s*=|\bexports\.[A-Za-z_$][\w$]*\s*=/u,
      'CommonJS `module.exports`/`exports.*` assignments are invalid in ESM `.mts` modules; use `export`.',
      'code',
      false,
      isMtsFile,
    ),
    defPass16Rule(
      'no-console-group-calls',
      'tooling',
      /\bconsole\.(?:group|groupCollapsed|groupEnd)\s*\(/u,
      'Remove stray `console.group`/`groupCollapsed`/`groupEnd` calls from authored source.',
    ),
    defPass16Rule(
      'no-console-count-call',
      'tooling',
      /\bconsole\.count\s*\(/u,
      'Remove stray `console.count()` diagnostic calls from authored source.',
    ),
    defPass16Rule(
      'no-global-alert-prompt',
      'tooling',
      /(?<![.\w$])(?:alert|prompt)\s*\(/u,
      'Avoid browser modal globals `alert()` / `prompt()` in committed source.',
    ),
    defPass16Rule(
      'no-nocommit-comment-marker',
      'tooling',
      /(?:\/\/|\/\*)\s*(?:NOCOMMIT|DO NOT SUBMIT)\b/iu,
      'Remove temporary `NOCOMMIT` / `DO NOT SUBMIT` debug code before committing.',
      'comments',
    ),
    defPass16Rule(
      'no-foreign-linter-directive',
      'tooling',
      /(?:\/\/|\/\*)\s*(?:tslint:disable|jshint\s|jslint\s|biome-ignore)\b/u,
      'Repository uses oxlint; remove obsolete TSLint/JSHint/JSLint/Biome suppression comments.',
      'comments',
    ),
    defPass16Rule(
      'no-prettier-ignore-directive',
      'tooling',
      /(?:\/\/|\/\*)\s*prettier-ignore\b/u,
      'Repository uses oxfmt, not Prettier; remove `prettier-ignore` comments.',
      'comments',
    ),
    defPass16Rule(
      'no-empty-loop-semicolon',
      'error-hygiene',
      /\b(?:while|for)\s*\([^)\n]+\)\s*;\s*$/mu,
      'Avoid accidental empty loop body terminated by a stray semicolon (`while (...);`).',
    ),
  ] as const

export const PASS16_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass16SourceInvariantRuleId, string>
> = Object.freeze({
  'no-await-non-async-literal':
    'Eliminates unnecessary microtask ticks from `await` on primitive literals',
  'no-double-await':
    'Removes redundant `await await` chains in async functions',
  'no-promise-allsettled-single':
    'Eliminates array/tuple wrapper overhead from single-element `Promise.allSettled`',
  'no-promise-resolve-empty-then':
    'Uses explicit `queueMicrotask()` over `Promise.resolve().then(...)`',
  'no-new-promise-noop-executor':
    'Prevents leaked never-settling `new Promise(() => {})` instances',
  'no-throw-void-expression':
    'Prevents throwing `undefined` via `throw void ...`',
  'no-throw-plain-object-literal':
    'Preserves stack traces by banning `throw { ... }` plain objects',
  'no-catch-binding-reassign':
    'Preserves original caught errors by banning catch-parameter reassignment',
  'no-boolean-return-if-else':
    'Simplifies `if (cond) { return true } else { return false }` to `return cond`',
  'no-import-self-dot':
    "Prevents ambiguous `from '.'` directory imports in native ESM",
  'no-import-node-modules-path':
    'Prevents brittle direct `node_modules/` import paths',
  'no-empty-export-braces':
    'Removes unnecessary `export {}` shims from ESM modules',
  'no-cjs-module-exports-in-mts':
    'Prevents ReferenceError crashes from `module.exports` in `.mts` modules',
  'no-console-group-calls':
    'Removes stray `console.group`/`groupEnd` diagnostics from source',
  'no-console-count-call':
    'Removes stray `console.count()` diagnostic calls from source',
  'no-global-alert-prompt':
    'Blocks browser `alert()`/`prompt()` calls in repository source',
  'no-nocommit-comment-marker':
    'Blocks temporary `NOCOMMIT`/`DO NOT SUBMIT` changes from landing',
  'no-foreign-linter-directive':
    'Keeps linter directives aligned exclusively with oxlint',
  'no-prettier-ignore-directive':
    'Keeps formatter directives aligned exclusively with oxfmt',
  'no-empty-loop-semicolon':
    'Catches accidental empty loop bodies caused by trailing semicolons',
})
