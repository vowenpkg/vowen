/**
 * @file Pass 40 (Loops 781–800) authored-source Code-is-Law invariants:
 *   TypeScript `Exclude`/`Extract`/`Pick`/`Omit` degeneracy, empty string
 *   intrinsic types, self-extending declarations, redundant same-operand
 *   logical/nullish/ternary expressions, and `!!Boolean(...)`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass40SourceInvariantRuleId =
  | 'no-ts-exclude-unknown-second'
  | 'no-ts-extract-unknown-second'
  | 'no-ts-extract-unknown-first'
  | 'no-ts-uppercase-empty-literal'
  | 'no-ts-lowercase-empty-literal'
  | 'no-ts-capitalize-empty-literal'
  | 'no-ts-uncapitalize-empty-literal'
  | 'no-ts-omit-keyof-same-ident'
  | 'no-ts-pick-keyof-same-ident'
  | 'no-ts-interface-self-extends'
  | 'no-ts-class-self-extends'
  | 'no-ts-type-direct-self-alias'
  | 'no-ts-nonnullable-primitive'
  | 'no-ts-noinfer-primitive'
  | 'no-nullish-coalesce-same-ident'
  | 'no-logical-or-same-ident'
  | 'no-logical-and-same-ident'
  | 'no-ternary-identical-ident-branches'
  | 'no-double-bang-boolean-call'
  | 'no-negated-nullish-coalesce-const'

export interface Pass40SourceInvariantRule {
  readonly id: Pass40SourceInvariantRuleId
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

function defPass40Rule(
  id: Pass40SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass40SourceInvariantRule {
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

export const PASS40_SOURCE_INVARIANT_RULES: readonly Pass40SourceInvariantRule[] =
  [
    defPass40Rule(
      'no-ts-exclude-unknown-second',
      'type-safety',
      /\bExclude<\s*[^<>,\n]+,\s*unknown\s*>/u,
      '`Exclude<T, unknown>` always evaluates to `never`.',
    ),
    defPass40Rule(
      'no-ts-extract-unknown-second',
      'type-safety',
      /\bExtract<\s*[^<>,\n]+,\s*unknown\s*>/u,
      '`Extract<T, unknown>` is a no-op and evaluates directly to `T`.',
    ),
    defPass40Rule(
      'no-ts-extract-unknown-first',
      'type-safety',
      /\bExtract<\s*unknown\s*,/u,
      '`Extract<unknown, U>` evaluates directly to `U`; avoid wrapping in `Extract`.',
    ),
    defPass40Rule(
      'no-ts-uppercase-empty-literal',
      'type-safety',
      /\bUppercase<\s*['"]['"]\s*>/u,
      "`Uppercase<''>` always evaluates to `''`.",
      'code-with-strings',
      true,
    ),
    defPass40Rule(
      'no-ts-lowercase-empty-literal',
      'type-safety',
      /\bLowercase<\s*['"]['"]\s*>/u,
      "`Lowercase<''>` always evaluates to `''`.",
      'code-with-strings',
      true,
    ),
    defPass40Rule(
      'no-ts-capitalize-empty-literal',
      'type-safety',
      /\bCapitalize<\s*['"]['"]\s*>/u,
      "`Capitalize<''>` always evaluates to `''`.",
      'code-with-strings',
      true,
    ),
    defPass40Rule(
      'no-ts-uncapitalize-empty-literal',
      'type-safety',
      /\bUncapitalize<\s*['"]['"]\s*>/u,
      "`Uncapitalize<''>` always evaluates to `''`.",
      'code-with-strings',
      true,
    ),
    defPass40Rule(
      'no-ts-omit-keyof-same-ident',
      'type-safety',
      /\bOmit<\s*([A-Za-z_$][\w$]*)\s*,\s*keyof\s+\1\s*>/u,
      '`Omit<T, keyof T>` strips every property and produces an empty object type.',
    ),
    defPass40Rule(
      'no-ts-pick-keyof-same-ident',
      'type-safety',
      /\bPick<\s*([A-Za-z_$][\w$]*)\s*,\s*keyof\s+\1\s*>/u,
      '`Pick<T, keyof T>` is a no-op; use `T` directly.',
      'code',
      true,
    ),
    defPass40Rule(
      'no-ts-interface-self-extends',
      'type-safety',
      /\binterface\s+([A-Za-z_$][\w$]*)\s+extends\s+\1\b/u,
      'An interface cannot extend itself (`interface Foo extends Foo`).',
    ),
    defPass40Rule(
      'no-ts-class-self-extends',
      'type-safety',
      /\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+\1\b/u,
      'A class cannot extend itself (`class Foo extends Foo`).',
    ),
    defPass40Rule(
      'no-ts-type-direct-self-alias',
      'type-safety',
      /\btype\s+([A-Za-z_$][\w$]*)\s*=\s*\1\s*(?:;|\r?\n|$)/u,
      'Circular self-referential type alias (`type Foo = Foo`) is invalid.',
    ),
    defPass40Rule(
      'no-ts-nonnullable-primitive',
      'type-safety',
      /\bNonNullable<\s*(?:string|number|boolean|symbol|bigint)\s*>/u,
      'Remove no-op `NonNullable<primitive>` wrapper around a non-nullable primitive.',
      'code',
      true,
    ),
    defPass40Rule(
      'no-ts-noinfer-primitive',
      'type-safety',
      /\bNoInfer<\s*(?:null|undefined|void)\s*>/u,
      'Remove redundant `NoInfer<null|undefined|void>` wrapper around a unit type.',
    ),
    defPass40Rule(
      'no-nullish-coalesce-same-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)[ \t]*\?\?[ \t]*\1(?=[ \t]*(?:[;,)}\]]|\r?\n(?![ \t]*[.?[])|$))/u,
      '`x ?? x` with identical operands is a redundant typo.',
    ),
    defPass40Rule(
      'no-logical-or-same-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)[ \t]*\|\|[ \t]*\1(?=[ \t]*(?:[;,)}\]]|\r?\n(?![ \t]*[.?[])|$))/u,
      '`x || x` with identical operands is a redundant typo.',
    ),
    defPass40Rule(
      'no-logical-and-same-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)[ \t]*&&[ \t]*\1(?=[ \t]*(?:[;,)}\]]|\r?\n(?![ \t]*[.?[])|$))/u,
      '`x && x` with identical operands is a redundant typo.',
    ),
    defPass40Rule(
      'no-ternary-identical-ident-branches',
      'error-hygiene',
      /\?[ \t]*([A-Za-z_$][\w$]*)[ \t]*:[ \t]*\1(?=[ \t]*(?:[;,)}\]]|\r?\n(?![ \t]*[.?[])|$))/u,
      'Ternary `cond ? x : x` returns the same identifier in both branches.',
    ),
    defPass40Rule(
      'no-double-bang-boolean-call',
      'v8-perf',
      /!!\s*Boolean\s*\(/u,
      'Remove redundant `!!` prefix on `Boolean(...)`.',
      'code',
      true,
    ),
    defPass40Rule(
      'no-negated-nullish-coalesce-const',
      'error-hygiene',
      /\b(?:null|undefined)\s*\?\?\s*(?:null|undefined)\b/u,
      'Avoid constant nullish-coalescing expression `null ?? undefined` / `undefined ?? null`.',
    ),
  ] as const

export const PASS40_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass40SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-exclude-unknown-second':
    'Catches constant-never `Exclude<T, unknown>` types',
  'no-ts-extract-unknown-second':
    'Removes no-op `Extract<T, unknown>` wrappers',
  'no-ts-extract-unknown-first':
    'Simplifies redundant `Extract<unknown, U>` types',
  'no-ts-uppercase-empty-literal': "Replaces `Uppercase<''>` with `''`",
  'no-ts-lowercase-empty-literal': "Replaces `Lowercase<''>` with `''`",
  'no-ts-capitalize-empty-literal': "Replaces `Capitalize<''>` with `''`",
  'no-ts-uncapitalize-empty-literal': "Replaces `Uncapitalize<''>` with `''`",
  'no-ts-omit-keyof-same-ident':
    'Catches degenerate empty `Omit<T, keyof T>` types',
  'no-ts-pick-keyof-same-ident':
    'Simplifies redundant `Pick<T, keyof T>` to `T`',
  'no-ts-interface-self-extends':
    'Catches cyclic `interface X extends X` declarations',
  'no-ts-class-self-extends': 'Catches cyclic `class X extends X` declarations',
  'no-ts-type-direct-self-alias':
    'Catches cyclic `type X = X` self-alias declarations',
  'no-ts-nonnullable-primitive':
    'Removes no-op `NonNullable<primitive>` wrappers',
  'no-ts-noinfer-primitive':
    'Removes redundant `NoInfer<null|undefined|void>` wrappers',
  'no-nullish-coalesce-same-ident':
    'Catches redundant `x ?? x` same-operand typos',
  'no-logical-or-same-ident': 'Catches redundant `x || x` same-operand typos',
  'no-logical-and-same-ident': 'Catches redundant `x && x` same-operand typos',
  'no-ternary-identical-ident-branches':
    'Catches tautological `cond ? x : x` ternary expressions',
  'no-double-bang-boolean-call':
    'Removes redundant `!!Boolean(...)` double boolean coercion',
  'no-negated-nullish-coalesce-const':
    'Eliminates constant `null ?? undefined` expressions',
})
