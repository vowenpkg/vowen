/**
 * @file Pass 35 (Loops 681–700) authored-source Code-is-Law invariants:
 *   TypeScript `never`/`unknown` utility-type collapse rules, redundant
 *   `Readonly<ReadonlyArray<T>>`, invalid `Record<unknown, T>`, and bitwise
 *   identity/coercion anti-patterns (`x ^ 0`, `x & -1`, `~~x`).
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass35SourceInvariantRuleId =
  | 'no-ts-readonly-never'
  | 'no-ts-uppercase-never'
  | 'no-ts-lowercase-never'
  | 'no-ts-capitalize-never'
  | 'no-ts-uncapitalize-never'
  | 'no-ts-awaited-never'
  | 'no-ts-pick-never-target'
  | 'no-ts-omit-never-target'
  | 'no-ts-extract-never-second'
  | 'no-ts-exclude-never-second'
  | 'no-ts-readonly-of-readonlyarray'
  | 'no-ts-readonlyset-of-never'
  | 'no-ts-readonlymap-of-never'
  | 'no-ts-partial-unknown'
  | 'no-ts-required-unknown'
  | 'no-ts-readonly-unknown'
  | 'no-ts-record-unknown-key'
  | 'no-bitwise-xor-zero-literal'
  | 'no-bitwise-and-neg-one-literal'
  | 'no-double-bitwise-not-ident'

export interface Pass35SourceInvariantRule {
  readonly id: Pass35SourceInvariantRuleId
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

function defPass35Rule(
  id: Pass35SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass35SourceInvariantRule {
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

export const PASS35_SOURCE_INVARIANT_RULES: readonly Pass35SourceInvariantRule[] =
  [
    defPass35Rule(
      'no-ts-readonly-never',
      'type-safety',
      /\bReadonly<\s*never\s*>/u,
      '`Readonly<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-uppercase-never',
      'type-safety',
      /\bUppercase<\s*never\s*>/u,
      '`Uppercase<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-lowercase-never',
      'type-safety',
      /\bLowercase<\s*never\s*>/u,
      '`Lowercase<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-capitalize-never',
      'type-safety',
      /\bCapitalize<\s*never\s*>/u,
      '`Capitalize<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-uncapitalize-never',
      'type-safety',
      /\bUncapitalize<\s*never\s*>/u,
      '`Uncapitalize<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-awaited-never',
      'type-safety',
      /\bAwaited<\s*never\s*>/u,
      '`Awaited<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-pick-never-target',
      'type-safety',
      /\bPick<\s*never\s*,/u,
      '`Pick<never, K>` targets the empty `never` type; specify a concrete object type.',
    ),
    defPass35Rule(
      'no-ts-omit-never-target',
      'type-safety',
      /\bOmit<\s*never\s*,/u,
      '`Omit<never, K>` targets the empty `never` type; specify a concrete object type.',
    ),
    defPass35Rule(
      'no-ts-extract-never-second',
      'type-safety',
      /\bExtract<\s*[^<>,\n]+,\s*never\s*>/u,
      '`Extract<T, never>` always evaluates to `never`.',
    ),
    defPass35Rule(
      'no-ts-exclude-never-second',
      'type-safety',
      /\bExclude<\s*[^<>,\n]+,\s*never\s*>/u,
      '`Exclude<T, never>` is always a no-op (`T`).',
    ),
    defPass35Rule(
      'no-ts-readonly-of-readonlyarray',
      'type-safety',
      /\bReadonly<\s*ReadonlyArray</u,
      '`ReadonlyArray<T>` is already readonly; remove redundant `Readonly<...>` wrapper.',
    ),
    defPass35Rule(
      'no-ts-readonlyset-of-never',
      'type-safety',
      /\bReadonlySet<\s*never\s*>/u,
      'Avoid empty `ReadonlySet<never>` type; narrow to a concrete element type.',
    ),
    defPass35Rule(
      'no-ts-readonlymap-of-never',
      'type-safety',
      /\bReadonlyMap<\s*never\s*,/u,
      'Avoid uninhabited `ReadonlyMap<never, V>` key type.',
    ),
    defPass35Rule(
      'no-ts-partial-unknown',
      'type-safety',
      /\bPartial<\s*unknown\s*>/u,
      '`Partial<unknown>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-required-unknown',
      'type-safety',
      /\bRequired<\s*unknown\s*>/u,
      '`Required<unknown>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-readonly-unknown',
      'type-safety',
      /\bReadonly<\s*unknown\s*>/u,
      '`Readonly<unknown>` always evaluates to `unknown`.',
      'code',
      true,
    ),
    defPass35Rule(
      'no-ts-record-unknown-key',
      'type-safety',
      /\bRecord<\s*unknown\s*,/u,
      '`Record<unknown, V>` violates the `PropertyKey` constraint; use `Record<string, V>`.',
    ),
    defPass35Rule(
      'no-bitwise-xor-zero-literal',
      'v8-perf',
      /(?<![.\w$])[A-Za-z_$][\w$]*\s*\^\s*0(?![.\dxbo])/u,
      'Avoid obscure `x ^ 0` bitwise no-op; use `Math.trunc(x)` if truncating.',
    ),
    defPass35Rule(
      'no-bitwise-and-neg-one-literal',
      'v8-perf',
      /(?<![.\w$])[A-Za-z_$][\w$]*\s*&\s*-1(?![.\dxbo])/u,
      'Avoid obscure `x & -1` bitwise no-op; use `Math.trunc(x)` if truncating.',
    ),
    defPass35Rule(
      'no-double-bitwise-not-ident',
      'modern-node',
      /~~\s*[A-Za-z_$][\w$]*/u,
      'Avoid obscure `~~x` double-bitwise truncation (wraps >32-bit values); use `Math.trunc(x)`.',
    ),
  ] as const

export const PASS35_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass35SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-readonly-never': 'Simplifies `Readonly<never>` to `never`',
  'no-ts-uppercase-never': 'Simplifies `Uppercase<never>` to `never`',
  'no-ts-lowercase-never': 'Simplifies `Lowercase<never>` to `never`',
  'no-ts-capitalize-never': 'Simplifies `Capitalize<never>` to `never`',
  'no-ts-uncapitalize-never': 'Simplifies `Uncapitalize<never>` to `never`',
  'no-ts-awaited-never': 'Simplifies `Awaited<never>` to `never`',
  'no-ts-pick-never-target': 'Catches degenerate `Pick<never, K>` types',
  'no-ts-omit-never-target': 'Catches degenerate `Omit<never, K>` types',
  'no-ts-extract-never-second':
    'Catches constant-never `Extract<T, never>` types',
  'no-ts-exclude-never-second': 'Removes no-op `Exclude<T, never>` wrappers',
  'no-ts-readonly-of-readonlyarray':
    'Removes redundant `Readonly<ReadonlyArray<T>>` wrappers',
  'no-ts-readonlyset-of-never':
    'Catches uninhabited `ReadonlySet<never>` types',
  'no-ts-readonlymap-of-never':
    'Catches uninhabited `ReadonlyMap<never, V>` types',
  'no-ts-partial-unknown': 'Simplifies `Partial<unknown>` to `unknown`',
  'no-ts-required-unknown': 'Simplifies `Required<unknown>` to `unknown`',
  'no-ts-readonly-unknown': 'Simplifies `Readonly<unknown>` to `unknown`',
  'no-ts-record-unknown-key':
    'Catches invalid `Record<unknown, V>` key constraints',
  'no-bitwise-xor-zero-literal':
    'Replaces obscure `x ^ 0` shifts with explicit `Math.trunc(x)`',
  'no-bitwise-and-neg-one-literal':
    'Replaces obscure `x & -1` bitwise masks with explicit `Math.trunc(x)`',
  'no-double-bitwise-not-ident':
    'Prevents 32-bit overflow bugs from `~~x` via `Math.trunc(x)`',
})
