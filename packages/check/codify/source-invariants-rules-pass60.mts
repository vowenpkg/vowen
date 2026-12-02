/**
 * @file Pass 60 (Loops 1,181–1,200) authored-source Code-is-Law invariants:
 *   TypeScript primitive-constraint violations (`ThisParameterType`,
 *   `OmitThisParameter`, `ReturnType`, `Parameters`, `ConstructorParameters`,
 *   `InstanceType`, string-case utils, `Record<boolean|bigint, V>`),
 *   disjoint `bigint`/`symbol` `Exclude`/`Extract`, and empty-tuple `[]`
 *   utility degeneracy.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass60SourceInvariantRuleId =
  | 'no-ts-this-parameter-type-prim'
  | 'no-ts-omit-this-parameter-prim'
  | 'no-ts-return-type-prim'
  | 'no-ts-parameters-prim'
  | 'no-ts-constructor-params-prim'
  | 'no-ts-instance-type-prim'
  | 'no-ts-uppercase-non-string-prim'
  | 'no-ts-lowercase-non-string-prim'
  | 'no-ts-capitalize-non-string-prim'
  | 'no-ts-uncapitalize-non-string-prim'
  | 'no-ts-record-boolean-or-bigint-key'
  | 'no-ts-exclude-bigint-symbol-disjoint'
  | 'no-ts-extract-bigint-symbol-disjoint'
  | 'no-ts-nonnullable-empty-tuple'
  | 'no-ts-awaited-empty-tuple'
  | 'no-ts-omit-pick-empty-tuple'
  | 'no-ts-required-empty-tuple'
  | 'no-ts-partial-empty-tuple'
  | 'no-ts-readonly-empty-tuple'
  | 'no-ts-noinfer-empty-tuple'

export interface Pass60SourceInvariantRule {
  readonly id: Pass60SourceInvariantRuleId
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

function defPass60Rule(
  id: Pass60SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass60SourceInvariantRule {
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

export const PASS60_SOURCE_INVARIANT_RULES: readonly Pass60SourceInvariantRule[] =
  [
    defPass60Rule(
      'no-ts-this-parameter-type-prim',
      'type-safety',
      /\bThisParameterType<\s*(?:string|number|boolean|symbol|bigint)\s*>/u,
      '`ThisParameterType` on a primitive type always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-omit-this-parameter-prim',
      'type-safety',
      /\bOmitThisParameter<\s*(?:string|number|boolean|symbol|bigint)\s*>/u,
      '`OmitThisParameter` on a primitive type is a no-op.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-return-type-prim',
      'type-safety',
      /\bReturnType<\s*(?:string|number|boolean|symbol|bigint)\s*>/u,
      '`ReturnType` on a primitive type fails the function constraint.',
    ),
    defPass60Rule(
      'no-ts-parameters-prim',
      'type-safety',
      /\bParameters<\s*(?:string|number|boolean|symbol|bigint)\s*>/u,
      '`Parameters` on a primitive type fails the function constraint.',
    ),
    defPass60Rule(
      'no-ts-constructor-params-prim',
      'type-safety',
      /\bConstructorParameters<\s*(?:string|number|boolean|symbol|bigint)\s*>/u,
      '`ConstructorParameters` on a primitive type fails the constructor constraint.',
    ),
    defPass60Rule(
      'no-ts-instance-type-prim',
      'type-safety',
      /\bInstanceType<\s*(?:string|number|boolean|symbol|bigint)\s*>/u,
      '`InstanceType` on a primitive type fails the constructor constraint.',
    ),
    defPass60Rule(
      'no-ts-uppercase-non-string-prim',
      'type-safety',
      /\bUppercase<\s*(?:number|boolean|symbol|bigint)\s*>/u,
      '`Uppercase` on a non-string primitive fails the `string` constraint.',
    ),
    defPass60Rule(
      'no-ts-lowercase-non-string-prim',
      'type-safety',
      /\bLowercase<\s*(?:number|boolean|symbol|bigint)\s*>/u,
      '`Lowercase` on a non-string primitive fails the `string` constraint.',
    ),
    defPass60Rule(
      'no-ts-capitalize-non-string-prim',
      'type-safety',
      /\bCapitalize<\s*(?:number|boolean|symbol|bigint)\s*>/u,
      '`Capitalize` on a non-string primitive fails the `string` constraint.',
    ),
    defPass60Rule(
      'no-ts-uncapitalize-non-string-prim',
      'type-safety',
      /\bUncapitalize<\s*(?:number|boolean|symbol|bigint)\s*>/u,
      '`Uncapitalize` on a non-string primitive fails the `string` constraint.',
    ),
    defPass60Rule(
      'no-ts-record-boolean-or-bigint-key',
      'type-safety',
      /\bRecord<\s*(?:boolean|bigint)\s*,/u,
      '`Record<boolean|bigint, V>` fails the `PropertyKey` constraint.',
    ),
    defPass60Rule(
      'no-ts-exclude-bigint-symbol-disjoint',
      'type-safety',
      /\bExclude<\s*(?:bigint\s*,\s*(?:string|number|boolean|symbol)|symbol\s*,\s*(?:string|number|boolean|bigint))\s*>/u,
      '`Exclude` across disjoint `bigint`/`symbol` primitives is a no-op.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-extract-bigint-symbol-disjoint',
      'type-safety',
      /\bExtract<\s*(?:bigint\s*,\s*(?:string|number|boolean|symbol)|symbol\s*,\s*(?:string|number|boolean|bigint))\s*>/u,
      '`Extract` across disjoint `bigint`/`symbol` primitives always evaluates to `never`.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-nonnullable-empty-tuple',
      'type-safety',
      /\bNonNullable<\s*\[\s*\]\s*>/u,
      '`NonNullable<[]>` is a no-op; use `[]` directly.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-awaited-empty-tuple',
      'type-safety',
      /\bAwaited<\s*\[\s*\]\s*>/u,
      '`Awaited<[]>` is a no-op; use `[]` directly.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-omit-pick-empty-tuple',
      'type-safety',
      /\b(?:Omit|Pick)<\s*\[\s*\]\s*,/u,
      'Avoid `Omit<[], K>` / `Pick<[], K>` on an empty tuple type.',
    ),
    defPass60Rule(
      'no-ts-required-empty-tuple',
      'type-safety',
      /\bRequired<\s*\[\s*\]\s*>/u,
      '`Required<[]>` is a no-op; use `[]` directly.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-partial-empty-tuple',
      'type-safety',
      /\bPartial<\s*\[\s*\]\s*>/u,
      '`Partial<[]>` is a no-op; use `[]` directly.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-readonly-empty-tuple',
      'type-safety',
      /\bReadonly<\s*\[\s*\]\s*>/u,
      'Prefer `readonly []` over `Readonly<[]>`.',
      'code',
      true,
    ),
    defPass60Rule(
      'no-ts-noinfer-empty-tuple',
      'type-safety',
      /\bNoInfer<\s*\[\s*\]\s*>/u,
      '`NoInfer<[]>` is a no-op; use `[]` directly.',
      'code',
      true,
    ),
  ] as const

export const PASS60_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass60SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-this-parameter-type-prim':
    'Simplifies `ThisParameterType` on primitives to `unknown`',
  'no-ts-omit-this-parameter-prim':
    'Unwraps no-op `OmitThisParameter` on primitives',
  'no-ts-return-type-prim': 'Catches invalid `ReturnType` on primitive types',
  'no-ts-parameters-prim': 'Catches invalid `Parameters` on primitive types',
  'no-ts-constructor-params-prim':
    'Catches invalid `ConstructorParameters` on primitive types',
  'no-ts-instance-type-prim':
    'Catches invalid `InstanceType` on primitive types',
  'no-ts-uppercase-non-string-prim':
    'Catches invalid `Uppercase` on non-string primitives',
  'no-ts-lowercase-non-string-prim':
    'Catches invalid `Lowercase` on non-string primitives',
  'no-ts-capitalize-non-string-prim':
    'Catches invalid `Capitalize` on non-string primitives',
  'no-ts-uncapitalize-non-string-prim':
    'Catches invalid `Uncapitalize` on non-string primitives',
  'no-ts-record-boolean-or-bigint-key':
    'Catches invalid `Record<boolean|bigint, V>` key constraints',
  'no-ts-exclude-bigint-symbol-disjoint':
    'Simplifies no-op `Exclude` over disjoint `bigint`/`symbol` types',
  'no-ts-extract-bigint-symbol-disjoint':
    'Simplifies disjoint `bigint`/`symbol` `Extract` to `never`',
  'no-ts-nonnullable-empty-tuple': 'Removes no-op `NonNullable<[]>` wrappers',
  'no-ts-awaited-empty-tuple': 'Removes no-op `Awaited<[]>` wrappers',
  'no-ts-omit-pick-empty-tuple':
    'Catches degenerate `Omit<[], K>` / `Pick<[], K>` types',
  'no-ts-required-empty-tuple': 'Removes no-op `Required<[]>` wrappers',
  'no-ts-partial-empty-tuple': 'Removes no-op `Partial<[]>` wrappers',
  'no-ts-readonly-empty-tuple': 'Replaces `Readonly<[]>` with `readonly []`',
  'no-ts-noinfer-empty-tuple': 'Removes no-op `NoInfer<[]>` wrappers',
})
