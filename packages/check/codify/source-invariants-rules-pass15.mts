/**
 * @file Pass 15 (Loops 281–300) authored-source Code-is-Law invariants:
 *   TypeScript erasable-syntax compliance, assertion & union hygiene,
 *   and impossible-comparison / NaN / Infinity arithmetic guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass15SourceInvariantRuleId =
  | 'no-ts-expect-error-without-reason'
  | 'no-ts-unnecessary-type-constraint'
  | 'no-ts-non-null-after-optional-call'
  | 'no-ts-double-non-null-assert'
  | 'no-ts-as-same-primitive'
  | 'no-ts-redundant-type-union-dup'
  | 'no-ts-never-intersection'
  | 'no-ts-unknown-union-absorb'
  | 'no-ts-duplicate-readonly-modifier'
  | 'no-ts-enum-declaration'
  | 'no-ts-parameter-property'
  | 'no-ts-import-equals-require'
  | 'no-ts-export-equals'
  | 'no-typeof-equality-non-string'
  | 'no-compare-typeof-to-typeof-self'
  | 'no-null-ordered-compare'
  | 'no-boolean-arithmetic'
  | 'no-nan-arithmetic-literal'
  | 'no-infinity-indeterminate-math'
  | 'no-ternary-identical-literal-branches'

export interface Pass15SourceInvariantRule {
  readonly id: Pass15SourceInvariantRuleId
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

function defPass15Rule(
  id: Pass15SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass15SourceInvariantRule {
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
    fileFilter: undefined,
  }
}

export const PASS15_SOURCE_INVARIANT_RULES: readonly Pass15SourceInvariantRule[] =
  [
    defPass15Rule(
      'no-ts-expect-error-without-reason',
      'type-safety',
      /@ts-expect-error[ \t]*$/mu,
      'Include a brief explanation after `@ts-expect-error` describing why the suppression is needed.',
      'comments',
    ),
    defPass15Rule(
      'no-ts-unnecessary-type-constraint',
      'type-safety',
      /<[A-Za-z_$][\w$]*\s+extends\s+(?:any|unknown)\s*>/u,
      'Remove redundant `extends unknown`/`extends any` generic constraint (`<T>` already defaults to `unknown`).',
      'code',
      true,
    ),
    defPass15Rule(
      'no-ts-non-null-after-optional-call',
      'type-safety',
      /\?\.\([^)\n]*\)!/u,
      'Avoid `fn?.()!` which contradicts optional chaining and throws when `fn` is nullish.',
    ),
    defPass15Rule(
      'no-ts-double-non-null-assert',
      'type-safety',
      /[A-Za-z0-9_$)\]]!!\s*[.;,)\]]/u,
      'Remove redundant double non-null assertion (`x!!`).',
    ),
    defPass15Rule(
      'no-ts-as-same-primitive',
      'type-safety',
      /(?<=["'])\s+as\s+string\b|\b\d+\s+as\s+number\b|\b(?:true|false)\s+as\s+boolean\b/u,
      'Remove redundant `as string`/`as number`/`as boolean` assertion on a matching primitive literal.',
      'code-with-strings',
      true,
    ),
    defPass15Rule(
      'no-ts-redundant-type-union-dup',
      'type-safety',
      /\b(string|number|boolean|null|undefined|unknown|void)\s*\|\s*\1\b/u,
      'Remove duplicate member in union type (e.g. `string | string`).',
      'code',
      true,
    ),
    defPass15Rule(
      'no-ts-never-intersection',
      'type-safety',
      /\bnever\s*&\s*[A-Za-z_$]|\b[A-Za-z_$][\w$]*\s*&\s*never\b/u,
      'Intersection with `never` always collapses to `never`.',
    ),
    defPass15Rule(
      'no-ts-unknown-union-absorb',
      'type-safety',
      /\b(?:string|number|boolean)\s*\|\s*unknown\b|\bunknown\s*\|\s*(?:string|number|boolean)\b/u,
      'Union with `unknown` absorbs all other types and simplifies to `unknown`.',
    ),
    defPass15Rule(
      'no-ts-duplicate-readonly-modifier',
      'type-safety',
      /\breadonly\s+readonly\b/u,
      'Remove duplicate `readonly readonly` modifier.',
      'code',
      true,
    ),
    defPass15Rule(
      'no-ts-enum-declaration',
      'esm',
      /^[ \t]*(?:export\s+)?enum\s+[A-Za-z_$]/mu,
      'Avoid runtime TypeScript `enum` declarations (incompatible with native Node type-stripping); use `as const` objects.',
    ),
    defPass15Rule(
      'no-ts-parameter-property',
      'esm',
      /\bconstructor\s*\([^)\n]*\b(?:public|private|protected)\s+[A-Za-z_$]/u,
      'Avoid TypeScript constructor parameter properties (incompatible with native Node type-stripping).',
    ),
    defPass15Rule(
      'no-ts-import-equals-require',
      'esm',
      /^[ \t]*import\s+[A-Za-z_$][\w$]*\s*=\s*require\s*\(/mu,
      'Avoid legacy `import x = require(...)` syntax; use standard ESM `import`.',
    ),
    defPass15Rule(
      'no-ts-export-equals',
      'esm',
      /^[ \t]*export\s*=\s*/mu,
      'Avoid legacy CommonJS `export =` syntax; use standard ESM exports.',
    ),
    defPass15Rule(
      'no-typeof-equality-non-string',
      'type-safety',
      /\btypeof\s+[A-Za-z_$][\w$.]*\s*[!=]==\s*(?:true|false|null|undefined|\d+)/u,
      '`typeof` always returns a string; comparing it strictly to a non-string literal is always false/true.',
    ),
    defPass15Rule(
      'no-compare-typeof-to-typeof-self',
      'type-safety',
      /\btypeof\s+([A-Za-z_$][\w$]*)\s*[!=]==\s*typeof\s+\1\b/u,
      'Comparing `typeof x` to `typeof x` is always constant.',
    ),
    defPass15Rule(
      'no-null-ordered-compare',
      'type-safety',
      /\b(?:null|undefined)\s*[<>]=|[A-Za-z0-9_$)\]]\s*[<>]=\s*(?:null|undefined)\b/u,
      'Avoid relational `<=`/`>=` comparisons against `null` or `undefined` (coerces `null` to `0` and `undefined` to `NaN`).',
    ),
    defPass15Rule(
      'no-boolean-arithmetic',
      'type-safety',
      /\b(?:true|false)\s*[+\-*/]\s*(?:true|false|\d+)/u,
      'Avoid implicit boolean arithmetic (`true + 1`); convert explicitly with `Number(...)`.',
    ),
    defPass15Rule(
      'no-nan-arithmetic-literal',
      'error-hygiene',
      /\bNaN\s*[+\-*/%]\s*|[+\-*/%]\s*NaN\b/u,
      'Arithmetic involving literal `NaN` always evaluates to `NaN`.',
    ),
    defPass15Rule(
      'no-infinity-indeterminate-math',
      'error-hygiene',
      /\bInfinity\s*\/\s*Infinity\b|\bInfinity\s*-\s*Infinity\b/u,
      '`Infinity / Infinity` and `Infinity - Infinity` always evaluate to `NaN`.',
    ),
    defPass15Rule(
      'no-ternary-identical-literal-branches',
      'error-hygiene',
      /\?\s*(['"][^'"\n]+['"]|\d+|true|false|null|undefined)\s*:\s*\1(?![.\w$])/u,
      'Ternary expression returns the exact same literal in both branches.',
      'code-with-strings',
    ),
  ] as const

export const PASS15_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass15SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-expect-error-without-reason':
    'Requires an explicit reason on every `@ts-expect-error` directive',
  'no-ts-unnecessary-type-constraint':
    'Removes redundant `extends unknown`/`extends any` generic constraints',
  'no-ts-non-null-after-optional-call':
    'Prevents runtime nullish crashes from contradictory `fn?.()!` calls',
  'no-ts-double-non-null-assert':
    'Removes redundant `x!!` double non-null assertions',
  'no-ts-as-same-primitive':
    'Removes redundant `as string`/`as number`/`as boolean` literal assertions',
  'no-ts-redundant-type-union-dup':
    'Deduplicates repeated primitive members in TypeScript union types',
  'no-ts-never-intersection':
    'Catches accidental `T & never` intersections that collapse to `never`',
  'no-ts-unknown-union-absorb':
    'Catches `T | unknown` unions where `unknown` silently absorbs `T`',
  'no-ts-duplicate-readonly-modifier':
    'Removes duplicate `readonly readonly` modifiers',
  'no-ts-enum-declaration':
    'Preserves native Node type-stripping compatibility by banning `enum`',
  'no-ts-parameter-property':
    'Preserves native Node type-stripping compatibility by banning parameter properties',
  'no-ts-import-equals-require':
    'Replaces legacy `import x = require(...)` with standard ESM imports',
  'no-ts-export-equals':
    'Replaces legacy CommonJS `export =` with standard ESM exports',
  'no-typeof-equality-non-string':
    'Catches impossible `typeof x === null/undefined/true/0` comparisons',
  'no-compare-typeof-to-typeof-self':
    'Catches tautological `typeof x === typeof x` comparisons',
  'no-null-ordered-compare':
    'Prevents coercive `<=`/`>=` comparisons against `null` and `undefined`',
  'no-boolean-arithmetic':
    'Prevents implicit numeric coercion in boolean arithmetic expressions',
  'no-nan-arithmetic-literal':
    'Catches dead arithmetic expressions involving literal `NaN`',
  'no-infinity-indeterminate-math':
    'Catches indeterminate `Infinity / Infinity` and `Infinity - Infinity`',
  'no-ternary-identical-literal-branches':
    'Catches dead ternaries returning identical literals on both branches',
})
