/**
 * @file Pass 50 (Loops 981–1,000) authored-source Code-is-Law invariants:
 *   TypeScript `{}` / `unknown` / `void` utility-type degeneracy, constant
 *   BigInt self-comparisons, and `in` operator on primitive literals.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass50SourceInvariantRuleId =
  | 'no-ts-omit-empty-object'
  | 'no-ts-pick-empty-object'
  | 'no-ts-nonnullable-empty-object'
  | 'no-ts-awaited-empty-object'
  | 'no-ts-noinfer-empty-object'
  | 'no-ts-return-type-unknown'
  | 'no-ts-parameters-unknown'
  | 'no-ts-constructor-parameters-unknown'
  | 'no-ts-instance-type-unknown'
  | 'no-ts-this-parameter-type-unknown'
  | 'no-ts-omit-this-parameter-unknown'
  | 'no-ts-uppercase-unknown'
  | 'no-ts-lowercase-unknown'
  | 'no-ts-capitalize-unknown'
  | 'no-ts-uncapitalize-unknown'
  | 'no-ts-awaited-unknown'
  | 'no-ts-readonlyarray-of-void'
  | 'no-const-bigint-self-equality'
  | 'no-const-bigint-lt-gt-self'
  | 'no-in-operator-primitive-rhs'

export interface Pass50SourceInvariantRule {
  readonly id: Pass50SourceInvariantRuleId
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

function defPass50Rule(
  id: Pass50SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass50SourceInvariantRule {
  // Identical property order and defaults as defRule() to preserve monomorphic V8 hidden classes.
  return {
    id,
    category,
    pattern,
    message,
    target,
    matchComments: false,
    allowCommentInside: false,
    allowStringStart,
    autoFixable,
    fileFilter: undefined,
  }
}

export const PASS50_SOURCE_INVARIANT_RULES: readonly Pass50SourceInvariantRule[] =
  [
    defPass50Rule(
      'no-ts-omit-empty-object',
      'type-safety',
      /\bOmit<\s*\{\s*\}\s*,/u,
      '`Omit<{}, K>` targets an empty object type; specify a concrete interface.',
    ),
    defPass50Rule(
      'no-ts-pick-empty-object',
      'type-safety',
      /\bPick<\s*\{\s*\}\s*,/u,
      '`Pick<{}, K>` targets an empty object type; specify a concrete interface.',
    ),
    defPass50Rule(
      'no-ts-nonnullable-empty-object',
      'type-safety',
      /\bNonNullable<\s*\{\s*\}\s*>/u,
      '`NonNullable<{}>` is a no-op; use `{}` or a concrete type.',
      'code',
      true,
    ),
    defPass50Rule(
      'no-ts-awaited-empty-object',
      'type-safety',
      /\bAwaited<\s*\{\s*\}\s*>/u,
      '`Awaited<{}>` is a no-op; use `{}` directly.',
      'code',
      true,
    ),
    defPass50Rule(
      'no-ts-noinfer-empty-object',
      'type-safety',
      /\bNoInfer<\s*\{\s*\}\s*>/u,
      'Remove redundant `NoInfer<{}>` wrapper around an empty object type.',
    ),
    defPass50Rule(
      'no-ts-return-type-unknown',
      'type-safety',
      /\bReturnType<\s*unknown\s*>/u,
      '`ReturnType<unknown>` fails the function constraint; pass a concrete function type.',
    ),
    defPass50Rule(
      'no-ts-parameters-unknown',
      'type-safety',
      /\bParameters<\s*unknown\s*>/u,
      '`Parameters<unknown>` fails the function constraint; pass a concrete function type.',
    ),
    defPass50Rule(
      'no-ts-constructor-parameters-unknown',
      'type-safety',
      /\bConstructorParameters<\s*unknown\s*>/u,
      '`ConstructorParameters<unknown>` fails the constructor constraint; pass a concrete constructor type.',
    ),
    defPass50Rule(
      'no-ts-instance-type-unknown',
      'type-safety',
      /\bInstanceType<\s*unknown\s*>/u,
      '`InstanceType<unknown>` fails the constructor constraint; pass a concrete constructor type.',
    ),
    defPass50Rule(
      'no-ts-this-parameter-type-unknown',
      'type-safety',
      /\bThisParameterType<\s*unknown\s*>/u,
      '`ThisParameterType<unknown>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass50Rule(
      'no-ts-omit-this-parameter-unknown',
      'type-safety',
      /\bOmitThisParameter<\s*unknown\s*>/u,
      '`OmitThisParameter<unknown>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass50Rule(
      'no-ts-uppercase-unknown',
      'type-safety',
      /\bUppercase<\s*unknown\s*>/u,
      '`Uppercase<unknown>` fails the `string` constraint; pass a string type.',
    ),
    defPass50Rule(
      'no-ts-lowercase-unknown',
      'type-safety',
      /\bLowercase<\s*unknown\s*>/u,
      '`Lowercase<unknown>` fails the `string` constraint; pass a string type.',
    ),
    defPass50Rule(
      'no-ts-capitalize-unknown',
      'type-safety',
      /\bCapitalize<\s*unknown\s*>/u,
      '`Capitalize<unknown>` fails the `string` constraint; pass a string type.',
    ),
    defPass50Rule(
      'no-ts-uncapitalize-unknown',
      'type-safety',
      /\bUncapitalize<\s*unknown\s*>/u,
      '`Uncapitalize<unknown>` fails the `string` constraint; pass a string type.',
    ),
    defPass50Rule(
      'no-ts-awaited-unknown',
      'type-safety',
      /\bAwaited<\s*unknown\s*>/u,
      '`Awaited<unknown>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass50Rule(
      'no-ts-readonlyarray-of-void',
      'type-safety',
      /\bReadonlyArray<\s*void\s*>/u,
      'Avoid `ReadonlyArray<void>`; model explicit element types or omit the array.',
    ),
    defPass50Rule(
      'no-const-bigint-self-equality',
      'error-hygiene',
      /(?<![.\w$])(\d+n)\s*[!=]==\s*\1(?![.\w$])/u,
      'Constant BigInt self-equality (`0n === 0n`) is always tautological.',
    ),
    defPass50Rule(
      'no-const-bigint-lt-gt-self',
      'error-hygiene',
      /(?<![.\w$])(\d+n)\s*(?:<=?|>=?)\s*\1(?![.\w$])/u,
      'Constant BigInt relational self-comparison (`0n < 0n`) is always tautological.',
    ),
    defPass50Rule(
      'no-in-operator-primitive-rhs',
      'error-hygiene',
      /['"][^'"\n]+['"]\s+in\s+(?:null|undefined|\d+|true|false)\b/u,
      "Using the `in` operator on a primitive literal (`'k' in null`) always throws `TypeError`.",
      'code-with-strings',
      false,
      true,
    ),
  ] as const

export const PASS50_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass50SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-omit-empty-object': 'Catches degenerate `Omit<{}, K>` types',
  'no-ts-pick-empty-object': 'Catches degenerate `Pick<{}, K>` types',
  'no-ts-nonnullable-empty-object': 'Removes no-op `NonNullable<{}>` wrappers',
  'no-ts-awaited-empty-object': 'Removes no-op `Awaited<{}>` wrappers',
  'no-ts-noinfer-empty-object': 'Removes redundant `NoInfer<{}>` wrappers',
  'no-ts-return-type-unknown':
    'Catches invalid `ReturnType<unknown>` constraint errors',
  'no-ts-parameters-unknown':
    'Catches invalid `Parameters<unknown>` constraint errors',
  'no-ts-constructor-parameters-unknown':
    'Catches invalid `ConstructorParameters<unknown>` constraint errors',
  'no-ts-instance-type-unknown':
    'Catches invalid `InstanceType<unknown>` constraint errors',
  'no-ts-this-parameter-type-unknown':
    'Simplifies `ThisParameterType<unknown>` to `unknown`',
  'no-ts-omit-this-parameter-unknown':
    'Simplifies `OmitThisParameter<unknown>` to `unknown`',
  'no-ts-uppercase-unknown':
    'Catches invalid `Uppercase<unknown>` constraint errors',
  'no-ts-lowercase-unknown':
    'Catches invalid `Lowercase<unknown>` constraint errors',
  'no-ts-capitalize-unknown':
    'Catches invalid `Capitalize<unknown>` constraint errors',
  'no-ts-uncapitalize-unknown':
    'Catches invalid `Uncapitalize<unknown>` constraint errors',
  'no-ts-awaited-unknown': 'Simplifies `Awaited<unknown>` to `unknown`',
  'no-ts-readonlyarray-of-void':
    'Flags meaningless `ReadonlyArray<void>` types',
  'no-const-bigint-self-equality':
    'Catches tautological BigInt self-equality checks',
  'no-const-bigint-lt-gt-self':
    'Catches tautological BigInt relational self-comparisons',
  'no-in-operator-primitive-rhs':
    'Prevents guaranteed `TypeError` from `in` operator on primitive literals',
})
