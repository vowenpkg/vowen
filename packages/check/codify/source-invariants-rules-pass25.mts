/**
 * @file Pass 25 (Loops 481–500) authored-source Code-is-Law invariants:
 *   TypeScript intrinsic/utility type precision (`Awaited`, `Uppercase`,
 *   `Lowercase`, `Readonly`, `Partial`, `Required`, `NonNullable`, `never`),
 *   and identity/zero arithmetic & bitwise operator bugs.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass25SourceInvariantRuleId =
  | 'no-ts-awaited-of-awaited'
  | 'no-ts-uppercase-of-uppercase'
  | 'no-ts-lowercase-of-lowercase'
  | 'no-ts-readonlyarray-of-never'
  | 'no-ts-return-type-never-arg'
  | 'no-ts-parameters-never-arg'
  | 'no-ts-readonly-primitive-alias'
  | 'no-ts-partial-primitive-alias'
  | 'no-ts-required-primitive-alias'
  | 'no-ts-nonnullable-null-only'
  | 'no-ts-any-intersection'
  | 'no-ts-unknown-intersection'
  | 'no-ts-never-union-redundant'
  | 'no-ts-asserts-any'
  | 'no-bitwise-or-and-same-ident'
  | 'no-bitwise-xor-same-ident'
  | 'no-subtract-same-ident'
  | 'no-divide-same-ident'
  | 'no-multiply-by-zero-literal'
  | 'no-add-subtract-zero-literal'

export interface Pass25SourceInvariantRule {
  readonly id: Pass25SourceInvariantRuleId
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

function defPass25Rule(
  id: Pass25SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass25SourceInvariantRule {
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

export const PASS25_SOURCE_INVARIANT_RULES: readonly Pass25SourceInvariantRule[] =
  [
    defPass25Rule(
      'no-ts-awaited-of-awaited',
      'type-safety',
      /\bAwaited<\s*Awaited</u,
      'Remove redundant nested `Awaited<Awaited<T>>`; `Awaited<T>` already unwraps recursively.',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-uppercase-of-uppercase',
      'type-safety',
      /\bUppercase<\s*Uppercase</u,
      'Remove redundant nested `Uppercase<Uppercase<S>>`; use `Uppercase<S>`.',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-lowercase-of-lowercase',
      'type-safety',
      /\bLowercase<\s*Lowercase</u,
      'Remove redundant nested `Lowercase<Lowercase<S>>`; use `Lowercase<S>`.',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-readonlyarray-of-never',
      'type-safety',
      /\bReadonlyArray<\s*never\s*>/u,
      'Use `readonly []` instead of `ReadonlyArray<never>` for an empty readonly tuple.',
    ),
    defPass25Rule(
      'no-ts-return-type-never-arg',
      'type-safety',
      /\bReturnType<\s*never\s*>/u,
      '`ReturnType<never>` collapses to `any` in TypeScript; specify a concrete function type.',
    ),
    defPass25Rule(
      'no-ts-parameters-never-arg',
      'type-safety',
      /\bParameters<\s*never\s*>/u,
      '`Parameters<never>` collapses to `never`; specify a concrete function type.',
    ),
    defPass25Rule(
      'no-ts-readonly-primitive-alias',
      'type-safety',
      /\bReadonly<\s*(?:string|number|boolean|null|undefined|void|symbol|bigint)\s*>/u,
      'Primitives are already immutable; remove no-op `Readonly<primitive>`.',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-partial-primitive-alias',
      'type-safety',
      /\bPartial<\s*(?:string|number|boolean|null|undefined|void|symbol|bigint)\s*>/u,
      'Remove no-op `Partial<primitive>` wrapper around a primitive type.',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-required-primitive-alias',
      'type-safety',
      /\bRequired<\s*(?:string|number|boolean|null|undefined|void|symbol|bigint)\s*>/u,
      'Remove no-op `Required<primitive>` wrapper around a primitive type.',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-nonnullable-null-only',
      'type-safety',
      /\bNonNullable<\s*(?:null|undefined)\s*>/u,
      '`NonNullable<null>` and `NonNullable<undefined>` always evaluate to `never`.',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-any-intersection',
      'type-safety',
      /\bany\s*&\s*[A-Za-z_$]|\b[A-Za-z_$][\w$]*\s*&\s*any\b/u,
      'Intersection with `any` erases the other type to `any`.',
    ),
    defPass25Rule(
      'no-ts-unknown-intersection',
      'type-safety',
      /\bunknown\s*&\s*[A-Za-z_$]|\b[A-Za-z_$][\w$]*\s*&\s*unknown\b/u,
      '`T & unknown` simplifies directly to `T`.',
    ),
    defPass25Rule(
      'no-ts-never-union-redundant',
      'type-safety',
      /\bnever\s*\|\s*(?:string|number|boolean)\b|\b(?:string|number|boolean)\s*\|\s*never\b/u,
      '`never` is the identity element of union types (`T | never` is simply `T`).',
      'code',
      true,
    ),
    defPass25Rule(
      'no-ts-asserts-any',
      'type-safety',
      /\basserts\s+[A-Za-z_$][\w$]*\s+is\s+any\b/u,
      'Do not write `asserts x is any`; narrow to a concrete structural type.',
    ),
    defPass25Rule(
      'no-bitwise-or-and-same-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\s*[|&]\s*\1(?![.\w$(|&])/u,
      '`x | x` and `x & x` with identical operands are redundant no-ops.',
    ),
    defPass25Rule(
      'no-bitwise-xor-same-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\^\s*\1(?![.\w$(])/u,
      '`x ^ x` always evaluates to `0`.',
    ),
    defPass25Rule(
      'no-subtract-same-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\s*-\s*\1(?![.\w$(-])/u,
      '`x - x` always evaluates to `0` (or `NaN` for `NaN`/`Infinity`).',
    ),
    defPass25Rule(
      'no-divide-same-ident',
      'error-hygiene',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\/\s*\1(?![.\w$(/])/u,
      '`x / x` always evaluates to `1` (or `NaN` for `0`).',
    ),
    defPass25Rule(
      'no-multiply-by-zero-literal',
      'error-hygiene',
      /(?<![\w$*])\*\s*0(?![.\dxbo])/u,
      'Multiplying by literal `0` always evaluates to `0` (or `NaN`).',
    ),
    defPass25Rule(
      'no-add-subtract-zero-literal',
      'v8-perf',
      /(?<![.\w$])[A-Za-z_$][\w$]*\s*[+-]\s*0(?![.\dxbo])/u,
      'Remove no-op `+ 0` / `- 0` arithmetic on identifiers (use `Number(x)` if coercing).',
    ),
  ] as const

export const PASS25_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass25SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-awaited-of-awaited':
    'Simplifies redundant nested `Awaited<Awaited<T>>` types',
  'no-ts-uppercase-of-uppercase':
    'Simplifies redundant nested `Uppercase<Uppercase<S>>` types',
  'no-ts-lowercase-of-lowercase':
    'Simplifies redundant nested `Lowercase<Lowercase<S>>` types',
  'no-ts-readonlyarray-of-never':
    'Uses concise `readonly []` over `ReadonlyArray<never>`',
  'no-ts-return-type-never-arg':
    'Prevents silent `any` collapse from `ReturnType<never>`',
  'no-ts-parameters-never-arg':
    'Catches impossible `Parameters<never>` utility types',
  'no-ts-readonly-primitive-alias':
    'Removes no-op `Readonly<primitive>` type wrappers',
  'no-ts-partial-primitive-alias':
    'Removes no-op `Partial<primitive>` type wrappers',
  'no-ts-required-primitive-alias':
    'Removes no-op `Required<primitive>` type wrappers',
  'no-ts-nonnullable-null-only':
    'Simplifies `NonNullable<null>` / `NonNullable<undefined>` to `never`',
  'no-ts-any-intersection':
    'Prevents `T & any` intersections from erasing type safety',
  'no-ts-unknown-intersection':
    'Removes redundant `T & unknown` intersection members',
  'no-ts-never-union-redundant':
    'Removes redundant `never` members from primitive union types',
  'no-ts-asserts-any': 'Blocks `asserts x is any` type-narrowing bypasses',
  'no-bitwise-or-and-same-ident':
    'Catches redundant `x | x` and `x & x` bitwise self-operations',
  'no-bitwise-xor-same-ident':
    'Catches constant-zero `x ^ x` bitwise XOR operations',
  'no-subtract-same-ident': 'Catches accidental `x - x` self-subtraction typos',
  'no-divide-same-ident': 'Catches accidental `x / x` self-division typos',
  'no-multiply-by-zero-literal':
    'Catches dead `* 0` constant-zero multiplications',
  'no-add-subtract-zero-literal':
    'Removes no-op `+ 0` / `- 0` arithmetic expressions',
})
