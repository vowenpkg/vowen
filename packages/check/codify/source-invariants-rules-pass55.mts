/**
 * @file Pass 55 (Loops 1,081–1,100) authored-source Code-is-Law invariants:
 *   TypeScript `void`/`null`/`undefined`/`unknown` utility-type degeneracy
 *   (`NoInfer`, `NonNullable`, `ThisParameterType`, `OmitThisParameter`,
 *   `Awaited<Promise<...>>`, `Record`, `Exclude`/`Extract`, `Omit`/`Pick`,
 *   `ReturnType`/`Parameters`/`InstanceType`, string case utils,
 *   `ReadonlySet`/`Map`).
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass55SourceInvariantRuleId =
  | 'no-ts-noinfer-unknown'
  | 'no-ts-nonnullable-unknown'
  | 'no-ts-this-parameter-type-unit'
  | 'no-ts-omit-this-parameter-unit'
  | 'no-ts-awaited-promise-unknown'
  | 'no-ts-awaited-promise-empty-object'
  | 'no-ts-record-unit-primitive-key'
  | 'no-ts-exclude-disjoint-units'
  | 'no-ts-extract-disjoint-units'
  | 'no-ts-omit-unit-primitive'
  | 'no-ts-pick-unit-primitive'
  | 'no-ts-return-type-unit-primitive'
  | 'no-ts-parameters-unit-primitive'
  | 'no-ts-constructor-params-unit-primitive'
  | 'no-ts-instance-type-unit-primitive'
  | 'no-ts-uppercase-unit-primitive'
  | 'no-ts-lowercase-unit-primitive'
  | 'no-ts-capitalize-unit-primitive'
  | 'no-ts-uncapitalize-unit-primitive'
  | 'no-ts-readonly-set-map-void'

export interface Pass55SourceInvariantRule {
  readonly id: Pass55SourceInvariantRuleId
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

function defPass55Rule(
  id: Pass55SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass55SourceInvariantRule {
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

export const PASS55_SOURCE_INVARIANT_RULES: readonly Pass55SourceInvariantRule[] =
  [
    defPass55Rule(
      'no-ts-noinfer-unknown',
      'type-safety',
      /\bNoInfer<\s*unknown\s*>/u,
      '`NoInfer<unknown>` is a no-op; use `unknown` directly.',
      'code',
      true,
    ),
    defPass55Rule(
      'no-ts-nonnullable-unknown',
      'type-safety',
      /\bNonNullable<\s*unknown\s*>/u,
      'Avoid obscure `NonNullable<unknown>`; declare a concrete structural type.',
    ),
    defPass55Rule(
      'no-ts-this-parameter-type-unit',
      'type-safety',
      /\bThisParameterType<\s*(?:void|null|undefined)\s*>/u,
      '`ThisParameterType<void|null|undefined>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass55Rule(
      'no-ts-omit-this-parameter-unit',
      'type-safety',
      /\bOmitThisParameter<\s*(?:void|null|undefined)\s*>/u,
      '`OmitThisParameter<void|null|undefined>` is a no-op on non-function unit types.',
      'code',
      true,
    ),
    defPass55Rule(
      'no-ts-awaited-promise-unknown',
      'type-safety',
      /\bAwaited<\s*Promise<\s*unknown\s*>\s*>/u,
      '`Awaited<Promise<unknown>>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass55Rule(
      'no-ts-awaited-promise-empty-object',
      'type-safety',
      /\bAwaited<\s*Promise<\s*\{\s*\}\s*>\s*>/u,
      '`Awaited<Promise<{}>>` always evaluates to `{}`.',
      'code',
      true,
    ),
    defPass55Rule(
      'no-ts-record-unit-primitive-key',
      'type-safety',
      /\bRecord<\s*(?:void|null|undefined)\s*,/u,
      '`Record<void|null|undefined, V>` fails the `PropertyKey` constraint.',
    ),
    defPass55Rule(
      'no-ts-exclude-disjoint-units',
      'type-safety',
      /\bExclude<\s*(?:null\s*,\s*undefined|undefined\s*,\s*null|void\s*,\s*null)\s*>/u,
      '`Exclude` across disjoint unit types (`null`/`undefined`/`void`) is a no-op.',
      'code',
      true,
    ),
    defPass55Rule(
      'no-ts-extract-disjoint-units',
      'type-safety',
      /\bExtract<\s*(?:null\s*,\s*undefined|undefined\s*,\s*null|void\s*,\s*null)\s*>/u,
      '`Extract` across disjoint unit types (`null`/`undefined`/`void`) always evaluates to `never`.',
      'code',
      true,
    ),
    defPass55Rule(
      'no-ts-omit-unit-primitive',
      'type-safety',
      /\bOmit<\s*(?:void|null|undefined)\s*,/u,
      '`Omit<void|null|undefined, K>` targets a non-object unit type.',
    ),
    defPass55Rule(
      'no-ts-pick-unit-primitive',
      'type-safety',
      /\bPick<\s*(?:void|null|undefined)\s*,/u,
      '`Pick<void|null|undefined, K>` targets a non-object unit type.',
    ),
    defPass55Rule(
      'no-ts-return-type-unit-primitive',
      'type-safety',
      /\bReturnType<\s*(?:void|null|undefined)\s*>/u,
      '`ReturnType<void|null|undefined>` fails the function constraint.',
    ),
    defPass55Rule(
      'no-ts-parameters-unit-primitive',
      'type-safety',
      /\bParameters<\s*(?:void|null|undefined)\s*>/u,
      '`Parameters<void|null|undefined>` fails the function constraint.',
    ),
    defPass55Rule(
      'no-ts-constructor-params-unit-primitive',
      'type-safety',
      /\bConstructorParameters<\s*(?:void|null|undefined)\s*>/u,
      '`ConstructorParameters<void|null|undefined>` fails the constructor constraint.',
    ),
    defPass55Rule(
      'no-ts-instance-type-unit-primitive',
      'type-safety',
      /\bInstanceType<\s*(?:void|null|undefined)\s*>/u,
      '`InstanceType<void|null|undefined>` fails the constructor constraint.',
    ),
    defPass55Rule(
      'no-ts-uppercase-unit-primitive',
      'type-safety',
      /\bUppercase<\s*(?:void|null|undefined)\s*>/u,
      '`Uppercase<void|null|undefined>` fails the `string` constraint.',
    ),
    defPass55Rule(
      'no-ts-lowercase-unit-primitive',
      'type-safety',
      /\bLowercase<\s*(?:void|null|undefined)\s*>/u,
      '`Lowercase<void|null|undefined>` fails the `string` constraint.',
    ),
    defPass55Rule(
      'no-ts-capitalize-unit-primitive',
      'type-safety',
      /\bCapitalize<\s*(?:void|null|undefined)\s*>/u,
      '`Capitalize<void|null|undefined>` fails the `string` constraint.',
    ),
    defPass55Rule(
      'no-ts-uncapitalize-unit-primitive',
      'type-safety',
      /\bUncapitalize<\s*(?:void|null|undefined)\s*>/u,
      '`Uncapitalize<void|null|undefined>` fails the `string` constraint.',
    ),
    defPass55Rule(
      'no-ts-readonly-set-map-void',
      'type-safety',
      /\b(?:ReadonlySet<\s*void\s*>|ReadonlyMap<\s*void\s*,)/u,
      'Avoid meaningless `ReadonlySet<void>` / `ReadonlyMap<void, V>` collection types.',
    ),
  ] as const

export const PASS55_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass55SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-noinfer-unknown': 'Simplifies `NoInfer<unknown>` to `unknown`',
  'no-ts-nonnullable-unknown':
    'Replaces obscure `NonNullable<unknown>` with concrete types',
  'no-ts-this-parameter-type-unit':
    'Simplifies `ThisParameterType<void|null|undefined>` to `unknown`',
  'no-ts-omit-this-parameter-unit':
    'Unwraps no-op `OmitThisParameter<void|null|undefined>`',
  'no-ts-awaited-promise-unknown':
    'Simplifies `Awaited<Promise<unknown>>` to `unknown`',
  'no-ts-awaited-promise-empty-object':
    'Simplifies `Awaited<Promise<{}>>` to `{}`',
  'no-ts-record-unit-primitive-key':
    'Catches invalid `Record<void|null|undefined, V>` key constraints',
  'no-ts-exclude-disjoint-units':
    'Simplifies no-op `Exclude` over disjoint unit types',
  'no-ts-extract-disjoint-units':
    'Simplifies disjoint unit-type `Extract` to `never`',
  'no-ts-omit-unit-primitive':
    'Catches degenerate `Omit<void|null|undefined, K>` types',
  'no-ts-pick-unit-primitive':
    'Catches degenerate `Pick<void|null|undefined, K>` types',
  'no-ts-return-type-unit-primitive':
    'Catches invalid `ReturnType<void|null|undefined>` constraints',
  'no-ts-parameters-unit-primitive':
    'Catches invalid `Parameters<void|null|undefined>` constraints',
  'no-ts-constructor-params-unit-primitive':
    'Catches invalid `ConstructorParameters<void|null|undefined>` constraints',
  'no-ts-instance-type-unit-primitive':
    'Catches invalid `InstanceType<void|null|undefined>` constraints',
  'no-ts-uppercase-unit-primitive':
    'Catches invalid `Uppercase<void|null|undefined>` constraints',
  'no-ts-lowercase-unit-primitive':
    'Catches invalid `Lowercase<void|null|undefined>` constraints',
  'no-ts-capitalize-unit-primitive':
    'Catches invalid `Capitalize<void|null|undefined>` constraints',
  'no-ts-uncapitalize-unit-primitive':
    'Catches invalid `Uncapitalize<void|null|undefined>` constraints',
  'no-ts-readonly-set-map-void':
    'Flags meaningless `ReadonlySet<void>` / `ReadonlyMap<void, V>` types',
})
