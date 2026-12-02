/**
 * @file Pass 20 (Loops 381–400) authored-source Code-is-Law invariants:
 *   redundant TypeScript utility-type nesting, `never`/`keyof` traps,
 *   dead nullish/logical short-circuits, and zero/boolean operator hazards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass20SourceInvariantRuleId =
  | 'no-ts-partial-of-partial'
  | 'no-ts-required-of-required'
  | 'no-ts-readonly-of-readonly'
  | 'no-ts-nonnullable-of-nonnullable'
  | 'no-ts-promise-of-promise'
  | 'no-ts-record-never-key'
  | 'no-ts-pick-never-key'
  | 'no-ts-omit-never-key'
  | 'no-ts-exclude-same-type'
  | 'no-ts-extract-same-type'
  | 'no-ts-keyof-never'
  | 'no-typeof-literal-primitive'
  | 'no-nullish-coalesce-non-null-literal'
  | 'no-logical-and-false-literal'
  | 'no-logical-or-true-literal'
  | 'no-bitwise-and-zero'
  | 'no-modulo-by-zero'
  | 'no-divide-by-zero-literal'
  | 'no-unary-plus-boolean-literal'
  | 'no-negated-boolean-literal'

export interface Pass20SourceInvariantRule {
  readonly id: Pass20SourceInvariantRuleId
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

function defPass20Rule(
  id: Pass20SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass20SourceInvariantRule {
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

export const PASS20_SOURCE_INVARIANT_RULES: readonly Pass20SourceInvariantRule[] =
  [
    defPass20Rule(
      'no-ts-partial-of-partial',
      'type-safety',
      /\bPartial<\s*Partial</u,
      'Remove redundant nested `Partial<Partial<T>>`; use `Partial<T>`.',
      'code',
      true,
    ),
    defPass20Rule(
      'no-ts-required-of-required',
      'type-safety',
      /\bRequired<\s*Required</u,
      'Remove redundant nested `Required<Required<T>>`; use `Required<T>`.',
      'code',
      true,
    ),
    defPass20Rule(
      'no-ts-readonly-of-readonly',
      'type-safety',
      /\bReadonly<\s*Readonly</u,
      'Remove redundant nested `Readonly<Readonly<T>>`; use `Readonly<T>`.',
      'code',
      true,
    ),
    defPass20Rule(
      'no-ts-nonnullable-of-nonnullable',
      'type-safety',
      /\bNonNullable<\s*NonNullable</u,
      'Remove redundant nested `NonNullable<NonNullable<T>>`; use `NonNullable<T>`.',
      'code',
      true,
    ),
    defPass20Rule(
      'no-ts-promise-of-promise',
      'type-safety',
      /\bPromise<\s*Promise</u,
      'Promises automatically unwrap; replace `Promise<Promise<T>>` with `Promise<T>`.',
      'code',
      true,
    ),
    defPass20Rule(
      'no-ts-record-never-key',
      'type-safety',
      /\bRecord<\s*never\s*,/u,
      '`Record<never, T>` accepts any object; use `Record<string, never>` for an empty record.',
    ),
    defPass20Rule(
      'no-ts-pick-never-key',
      'type-safety',
      /\bPick<[^,\n]+,\s*never\s*>/u,
      '`Pick<T, never>` produces an empty `{}` object type.',
    ),
    defPass20Rule(
      'no-ts-omit-never-key',
      'type-safety',
      /\bOmit<[^,\n]+,\s*never\s*>/u,
      '`Omit<T, never>` is a no-op identical to `T`.',
    ),
    defPass20Rule(
      'no-ts-exclude-same-type',
      'type-safety',
      /\bExclude<\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*>/u,
      '`Exclude<T, T>` always evaluates to `never`.',
    ),
    defPass20Rule(
      'no-ts-extract-same-type',
      'type-safety',
      /\bExtract<\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*>/u,
      '`Extract<T, T>` is a no-op identical to `T`.',
    ),
    defPass20Rule(
      'no-ts-keyof-never',
      'type-safety',
      /\bkeyof\s+never\b/u,
      'Use `PropertyKey` explicitly instead of cryptic `keyof never`.',
    ),
    defPass20Rule(
      'no-typeof-literal-primitive',
      'type-safety',
      /\btypeof\s+(?:true|false|null|undefined|\d+)\b/u,
      '`typeof` on a constant primitive literal is statically known.',
    ),
    defPass20Rule(
      'no-nullish-coalesce-non-null-literal',
      'error-hygiene',
      /(?:(?<=["'])|\b\d+|\btrue|\bfalse)\s*\?\?\s*/u,
      'Left-hand side of `??` is a non-nullish literal; the right-hand fallback is unreachable.',
      'code-with-strings',
    ),
    defPass20Rule(
      'no-logical-and-false-literal',
      'error-hygiene',
      /(?:^|[([{,?:]|(?<![!=<>])=)\s*false\s*&&\s*[A-Za-z_$(]/u,
      '`false && ...` always short-circuits and makes the right-hand branch unreachable.',
    ),
    defPass20Rule(
      'no-logical-or-true-literal',
      'error-hygiene',
      /(?:^|[([{,?:]|(?<![!=<>])=)\s*true\s*\|\|\s*[A-Za-z_$(]/u,
      '`true || ...` always short-circuits and makes the right-hand branch unreachable.',
    ),
    defPass20Rule(
      'no-bitwise-and-zero',
      'error-hygiene',
      /[A-Za-z0-9_$)\]]\s*&\s*0(?![.\dxbo])/u,
      '`x & 0` always evaluates to `0`.',
    ),
    defPass20Rule(
      'no-modulo-by-zero',
      'error-hygiene',
      /%\s*0(?![.\dxbo])/u,
      'Modulo by literal `0` (`x % 0`) always evaluates to `NaN`.',
    ),
    defPass20Rule(
      'no-divide-by-zero-literal',
      'error-hygiene',
      /(?<![/*])\/\s*0(?![.\dxbo])/u,
      'Division by literal `0` produces `Infinity`/`-Infinity`/`NaN`.',
    ),
    defPass20Rule(
      'no-unary-plus-boolean-literal',
      'modern-node',
      /(?<![\w$])\+\s*(?:true|false)\b/u,
      'Replace cryptic `+true`/`+false` with explicit `1`/`0`.',
    ),
    defPass20Rule(
      'no-negated-boolean-literal',
      'modern-node',
      /(?<!!)!\s*(?:true|false)\b/u,
      'Replace negated boolean literals (`!true`/`!false`) directly with `false`/`true`.',
      'code',
      true,
    ),
  ] as const

export const PASS20_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass20SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-partial-of-partial':
    'Simplifies redundant nested `Partial<Partial<T>>` types',
  'no-ts-required-of-required':
    'Simplifies redundant nested `Required<Required<T>>` types',
  'no-ts-readonly-of-readonly':
    'Simplifies redundant nested `Readonly<Readonly<T>>` types',
  'no-ts-nonnullable-of-nonnullable':
    'Simplifies redundant nested `NonNullable<NonNullable<T>>` types',
  'no-ts-promise-of-promise':
    'Simplifies impossible nested `Promise<Promise<T>>` return types',
  'no-ts-record-never-key':
    'Prevents overly permissive `Record<never, T>` empty-object types',
  'no-ts-pick-never-key': 'Catches empty `Pick<T, never>` utility types',
  'no-ts-omit-never-key': 'Removes no-op `Omit<T, never>` utility wrappers',
  'no-ts-exclude-same-type':
    'Catches `Exclude<T, T>` collapsing unconditionally to `never`',
  'no-ts-extract-same-type': 'Removes no-op `Extract<T, T>` utility wrappers',
  'no-ts-keyof-never': 'Uses explicit `PropertyKey` instead of `keyof never`',
  'no-typeof-literal-primitive':
    'Removes constant `typeof` checks on primitive literals',
  'no-nullish-coalesce-non-null-literal':
    'Catches dead `??` fallbacks after non-nullish literals',
  'no-logical-and-false-literal':
    'Catches dead unreachable branches after `false && ...`',
  'no-logical-or-true-literal':
    'Catches dead unreachable branches after `true || ...`',
  'no-bitwise-and-zero': 'Catches constant-zero `x & 0` bitwise expressions',
  'no-modulo-by-zero': 'Prevents guaranteed `NaN` from `x % 0`',
  'no-divide-by-zero-literal':
    'Prevents `Infinity`/`NaN` from division by literal `0`',
  'no-unary-plus-boolean-literal':
    'Replaces cryptic `+true`/`+false` with explicit `1`/`0`',
  'no-negated-boolean-literal':
    'Simplifies `!true`/`!false` directly to `false`/`true`',
})
