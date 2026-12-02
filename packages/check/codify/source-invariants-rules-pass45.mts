/**
 * @file Pass 45 (Loops 881–900) authored-source Code-is-Law invariants:
 *   TypeScript `Omit`/`Pick`/`Readonly`/`Awaited`/`NonNullable`/`Exclude`/
 *   `Extract`/`keyof`/`Partial`/`Required` degeneracy and constant literal
 *   comparison/instanceof bugs.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass45SourceInvariantRuleId =
  | 'no-ts-omit-unknown-target'
  | 'no-ts-pick-unknown-target'
  | 'no-ts-readonly-of-readonlyset'
  | 'no-ts-readonly-of-readonlymap'
  | 'no-ts-readonly-of-readonly-array-syntax'
  | 'no-ts-awaited-promise-never'
  | 'no-ts-nonnullable-null-undefined-union'
  | 'no-ts-exclude-disjoint-primitives'
  | 'no-ts-keyof-unit-primitive'
  | 'no-ts-extract-disjoint-primitives'
  | 'no-ts-awaited-promise-primitive'
  | 'no-ts-partial-empty-object'
  | 'no-ts-required-empty-object'
  | 'no-ts-readonly-empty-object'
  | 'no-const-number-lt-gt-self'
  | 'no-const-instanceof-primitive-literal'
  | 'no-const-boolean-equality-literal'
  | 'no-const-null-undefined-strict-eq'
  | 'no-const-number-self-equality'
  | 'no-const-empty-string-equality'

export interface Pass45SourceInvariantRule {
  readonly id: Pass45SourceInvariantRuleId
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

function defPass45Rule(
  id: Pass45SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
  allowStringStart = false,
): Pass45SourceInvariantRule {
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

export const PASS45_SOURCE_INVARIANT_RULES: readonly Pass45SourceInvariantRule[] =
  [
    defPass45Rule(
      'no-ts-omit-unknown-target',
      'type-safety',
      /\bOmit<\s*unknown\s*,/u,
      '`Omit<unknown, K>` targets `unknown`; specify a concrete object type.',
    ),
    defPass45Rule(
      'no-ts-pick-unknown-target',
      'type-safety',
      /\bPick<\s*unknown\s*,/u,
      '`Pick<unknown, K>` targets `unknown`; specify a concrete object type.',
    ),
    defPass45Rule(
      'no-ts-readonly-of-readonlyset',
      'type-safety',
      /\bReadonly<\s*ReadonlySet</u,
      '`ReadonlySet<T>` is already readonly; remove redundant `Readonly<...>` wrapper.',
    ),
    defPass45Rule(
      'no-ts-readonly-of-readonlymap',
      'type-safety',
      /\bReadonly<\s*ReadonlyMap</u,
      '`ReadonlyMap<K, V>` is already readonly; remove redundant `Readonly<...>` wrapper.',
    ),
    defPass45Rule(
      'no-ts-readonly-of-readonly-array-syntax',
      'type-safety',
      /\bReadonly<\s*readonly\s+/u,
      '`readonly T[]` is already readonly; remove redundant `Readonly<...>` wrapper.',
    ),
    defPass45Rule(
      'no-ts-awaited-promise-never',
      'type-safety',
      /\bAwaited<\s*Promise<\s*never\s*>\s*>/u,
      '`Awaited<Promise<never>>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-nonnullable-null-undefined-union',
      'type-safety',
      /\bNonNullable<\s*(?:null\s*\|\s*undefined|undefined\s*\|\s*null)\s*>/u,
      '`NonNullable<null | undefined>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-exclude-disjoint-primitives',
      'type-safety',
      /\bExclude<\s*(?:string\s*,\s*(?:number|boolean)|number\s*,\s*(?:string|boolean)|boolean\s*,\s*(?:string|number))\s*>/u,
      'Excluding a disjoint primitive type is a no-op; use the first type directly.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-keyof-unit-primitive',
      'type-safety',
      /\bkeyof\s+(?:null|undefined|void)\b/u,
      '`keyof null`, `keyof undefined`, and `keyof void` always evaluate to `never`.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-extract-disjoint-primitives',
      'type-safety',
      /\bExtract<\s*(?:string\s*,\s*(?:number|boolean)|number\s*,\s*(?:string|boolean)|boolean\s*,\s*(?:string|number))\s*>/u,
      'Extracting between disjoint primitive types always evaluates to `never`.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-awaited-promise-primitive',
      'type-safety',
      /\bAwaited<\s*Promise<\s*(?:string|number|boolean|null|undefined|void|symbol|bigint)\s*>\s*>/u,
      '`Awaited<Promise<primitive>>` simplifies directly to the inner primitive type.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-partial-empty-object',
      'type-safety',
      /\bPartial<\s*\{\s*\}\s*>/u,
      '`Partial<{}>` is a no-op; use `{}` or a concrete interface.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-required-empty-object',
      'type-safety',
      /\bRequired<\s*\{\s*\}\s*>/u,
      '`Required<{}>` is a no-op; use `{}` or a concrete interface.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-ts-readonly-empty-object',
      'type-safety',
      /\bReadonly<\s*\{\s*\}\s*>/u,
      '`Readonly<{}>` is a no-op; use `{}` or a concrete interface.',
      'code',
      true,
    ),
    defPass45Rule(
      'no-const-number-lt-gt-self',
      'error-hygiene',
      /(?<![.\w$])(\d+)\s*(?:<=?|>=?)\s*\1(?![.\w$])/u,
      'Constant numeric self-comparison (`n < n` / `n <= n`) is always tautological.',
    ),
    defPass45Rule(
      'no-const-instanceof-primitive-literal',
      'error-hygiene',
      /(?<![.\w$])(?:null|undefined|true|false|\d+)\s+instanceof\s+[A-Za-z_$][\w$]*/u,
      'Primitive literals are never instances of a constructor (`instanceof` is always `false`).',
    ),
    defPass45Rule(
      'no-const-boolean-equality-literal',
      'error-hygiene',
      /\b(?:true|false)\s*[!=]==\s*(?:true|false)\b/u,
      'Avoid constant boolean literal comparisons such as `true === false`.',
    ),
    defPass45Rule(
      'no-const-null-undefined-strict-eq',
      'error-hygiene',
      /\b(?:null\s*[!=]==\s*undefined|undefined\s*[!=]==\s*null)\b/u,
      '`null === undefined` is always `false` (`null !== undefined` is always `true`).',
    ),
    defPass45Rule(
      'no-const-number-self-equality',
      'error-hygiene',
      /(?<![.\w$])(\d+)\s*[!=]==\s*\1(?![.\w$])/u,
      'Constant numeric self-equality (`0 === 0`, `1 !== 1`) is always tautological.',
    ),
    defPass45Rule(
      'no-const-empty-string-equality',
      'error-hygiene',
      /['"]['"]\s*[!=]==\s*['"]['"]/u,
      "Constant empty-string equality (`'' === ''`) is always tautological.",
      'code-with-strings',
      false,
      true,
    ),
  ] as const

export const PASS45_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass45SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-omit-unknown-target': 'Catches degenerate `Omit<unknown, K>` types',
  'no-ts-pick-unknown-target': 'Catches degenerate `Pick<unknown, K>` types',
  'no-ts-readonly-of-readonlyset':
    'Removes redundant `Readonly<ReadonlySet<T>>` wrappers',
  'no-ts-readonly-of-readonlymap':
    'Removes redundant `Readonly<ReadonlyMap<K, V>>` wrappers',
  'no-ts-readonly-of-readonly-array-syntax':
    'Removes redundant `Readonly<readonly T[]>` wrappers',
  'no-ts-awaited-promise-never':
    'Simplifies `Awaited<Promise<never>>` to `never`',
  'no-ts-nonnullable-null-undefined-union':
    'Simplifies `NonNullable<null | undefined>` to `never`',
  'no-ts-exclude-disjoint-primitives':
    'Simplifies no-op disjoint `Exclude<A, B>` primitive types',
  'no-ts-keyof-unit-primitive':
    'Simplifies `keyof null|undefined|void` to `never`',
  'no-ts-extract-disjoint-primitives':
    'Simplifies disjoint `Extract<A, B>` primitive types to `never`',
  'no-ts-awaited-promise-primitive':
    'Simplifies `Awaited<Promise<primitive>>` directly to the primitive type',
  'no-ts-partial-empty-object': 'Removes no-op `Partial<{}>` wrappers',
  'no-ts-required-empty-object': 'Removes no-op `Required<{}>` wrappers',
  'no-ts-readonly-empty-object': 'Removes no-op `Readonly<{}>` wrappers',
  'no-const-number-lt-gt-self':
    'Catches tautological numeric relational self-comparisons',
  'no-const-instanceof-primitive-literal':
    'Catches constant-false `literal instanceof Ctor` checks',
  'no-const-boolean-equality-literal':
    'Catches constant boolean literal equality expressions',
  'no-const-null-undefined-strict-eq':
    'Catches constant `null === undefined` / `null !== undefined` checks',
  'no-const-number-self-equality':
    'Catches tautological numeric equality self-comparisons',
  'no-const-empty-string-equality':
    "Catches tautological `'' === ''` constant comparisons",
})
