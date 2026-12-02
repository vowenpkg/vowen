/**
 * @file Pass 30 (Loops 581–600) authored-source Code-is-Law invariants:
 *   TypeScript string-case/NoInfer/utility `never` precision,
 *   `Awaited<primitive>`, `keyof any/unknown`, and identity
 *   shift/modulo/multiply/divide operators.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass30SourceInvariantRuleId =
  | 'no-ts-capitalize-of-capitalize'
  | 'no-ts-uncapitalize-of-uncapitalize'
  | 'no-ts-constructor-parameters-never'
  | 'no-ts-instance-type-never'
  | 'no-ts-this-parameter-type-never'
  | 'no-ts-omit-this-parameter-never'
  | 'no-ts-required-never'
  | 'no-ts-exclude-never-first'
  | 'no-ts-extract-never-first'
  | 'no-ts-nonnullable-never'
  | 'no-ts-awaited-primitive'
  | 'no-ts-keyof-any'
  | 'no-ts-keyof-unknown'
  | 'no-ts-noinfer-never'
  | 'no-ts-noinfer-of-noinfer'
  | 'no-ts-partial-never'
  | 'no-shift-by-zero-literal'
  | 'no-modulo-by-one-literal'
  | 'no-multiply-by-one-literal'
  | 'no-divide-by-one-literal'

export interface Pass30SourceInvariantRule {
  readonly id: Pass30SourceInvariantRuleId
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

function defPass30Rule(
  id: Pass30SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass30SourceInvariantRule {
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

export const PASS30_SOURCE_INVARIANT_RULES: readonly Pass30SourceInvariantRule[] =
  [
    defPass30Rule(
      'no-ts-capitalize-of-capitalize',
      'type-safety',
      /\bCapitalize<\s*Capitalize</u,
      'Remove redundant nested `Capitalize<Capitalize<S>>`; use `Capitalize<S>`.',
      'code',
      true,
    ),
    defPass30Rule(
      'no-ts-uncapitalize-of-uncapitalize',
      'type-safety',
      /\bUncapitalize<\s*Uncapitalize</u,
      'Remove redundant nested `Uncapitalize<Uncapitalize<S>>`; use `Uncapitalize<S>`.',
      'code',
      true,
    ),
    defPass30Rule(
      'no-ts-constructor-parameters-never',
      'type-safety',
      /\bConstructorParameters<\s*never\s*>/u,
      '`ConstructorParameters<never>` collapses to `never`; specify a constructor type.',
    ),
    defPass30Rule(
      'no-ts-instance-type-never',
      'type-safety',
      /\bInstanceType<\s*never\s*>/u,
      '`InstanceType<never>` collapses to `any`; specify a concrete constructor type.',
    ),
    defPass30Rule(
      'no-ts-this-parameter-type-never',
      'type-safety',
      /\bThisParameterType<\s*never\s*>/u,
      '`ThisParameterType<never>` collapses to `unknown`; specify a concrete function type.',
    ),
    defPass30Rule(
      'no-ts-omit-this-parameter-never',
      'type-safety',
      /\bOmitThisParameter<\s*never\s*>/u,
      '`OmitThisParameter<never>` collapses to `never`; specify a concrete function type.',
    ),
    defPass30Rule(
      'no-ts-required-never',
      'type-safety',
      /\bRequired<\s*never\s*>/u,
      '`Required<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass30Rule(
      'no-ts-exclude-never-first',
      'type-safety',
      /\bExclude<\s*never\s*,/u,
      '`Exclude<never, U>` always evaluates to `never`.',
    ),
    defPass30Rule(
      'no-ts-extract-never-first',
      'type-safety',
      /\bExtract<\s*never\s*,/u,
      '`Extract<never, U>` always evaluates to `never`.',
    ),
    defPass30Rule(
      'no-ts-nonnullable-never',
      'type-safety',
      /\bNonNullable<\s*never\s*>/u,
      '`NonNullable<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass30Rule(
      'no-ts-awaited-primitive',
      'type-safety',
      /\bAwaited<\s*(?:string|number|boolean|null|undefined|void|symbol|bigint)\s*>/u,
      'Primitives are not Promise-like; remove no-op `Awaited<primitive>`.',
      'code',
      true,
    ),
    defPass30Rule(
      'no-ts-keyof-any',
      'type-safety',
      /\bkeyof\s+any\b/u,
      'Use explicit `PropertyKey` (`string | number | symbol`) instead of `keyof any`.',
    ),
    defPass30Rule(
      'no-ts-keyof-unknown',
      'type-safety',
      /\bkeyof\s+unknown\b/u,
      '`keyof unknown` always evaluates to `never`.',
    ),
    defPass30Rule(
      'no-ts-noinfer-never',
      'type-safety',
      /\bNoInfer<\s*never\s*>/u,
      '`NoInfer<never>` always evaluates to `never`.',
    ),
    defPass30Rule(
      'no-ts-noinfer-of-noinfer',
      'type-safety',
      /\bNoInfer<\s*NoInfer</u,
      'Remove redundant nested `NoInfer<NoInfer<T>>`; use `NoInfer<T>`.',
      'code',
      true,
    ),
    defPass30Rule(
      'no-ts-partial-never',
      'type-safety',
      /\bPartial<\s*never\s*>/u,
      '`Partial<never>` always evaluates to `never`.',
      'code',
      true,
    ),
    defPass30Rule(
      'no-shift-by-zero-literal',
      'v8-perf',
      /(?<![.\w$])[A-Za-z_$][\w$]*\s*(?:<<|>>)\s*0(?![.\dxbo])/u,
      'Avoid obscure `x << 0` / `x >> 0` integer truncation; use `Math.trunc(x)` or explicit bitwise intent.',
    ),
    defPass30Rule(
      'no-modulo-by-one-literal',
      'error-hygiene',
      /(?<![.\w$])[A-Za-z_$][\w$]*\s*%\s*1(?![.\dxbo])/u,
      'Avoid `x % 1` (always `0` for integers); use explicit fractional helper if intentional.',
    ),
    defPass30Rule(
      'no-multiply-by-one-literal',
      'v8-perf',
      /(?<![.\w$*])[A-Za-z_$][\w$]*\s*\*\s*1(?![.\dxbo])/u,
      'Remove no-op `* 1` identity multiplication (use `Number(x)` if coercing).',
    ),
    defPass30Rule(
      'no-divide-by-one-literal',
      'v8-perf',
      /(?<![.\w$/])[A-Za-z_$][\w$]*\s*\/\s*1(?![.\dxbo/])/u,
      'Remove no-op `/ 1` identity division (use `Number(x)` if coercing).',
    ),
  ] as const

export const PASS30_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass30SourceInvariantRuleId, string>
> = Object.freeze({
  'no-ts-capitalize-of-capitalize':
    'Simplifies redundant nested `Capitalize<Capitalize<S>>` types',
  'no-ts-uncapitalize-of-uncapitalize':
    'Simplifies redundant nested `Uncapitalize<Uncapitalize<S>>` types',
  'no-ts-constructor-parameters-never':
    'Catches impossible `ConstructorParameters<never>` utility types',
  'no-ts-instance-type-never':
    'Prevents silent `any` collapse from `InstanceType<never>`',
  'no-ts-this-parameter-type-never':
    'Prevents silent `unknown` collapse from `ThisParameterType<never>`',
  'no-ts-omit-this-parameter-never':
    'Catches impossible `OmitThisParameter<never>` utility types',
  'no-ts-required-never': 'Simplifies `Required<never>` to `never`',
  'no-ts-exclude-never-first':
    'Catches degenerate `Exclude<never, U>` utility types',
  'no-ts-extract-never-first':
    'Catches degenerate `Extract<never, U>` utility types',
  'no-ts-nonnullable-never': 'Simplifies `NonNullable<never>` to `never`',
  'no-ts-awaited-primitive': 'Removes no-op `Awaited<primitive>` type wrappers',
  'no-ts-keyof-any': 'Prefers explicit `PropertyKey` over `keyof any`',
  'no-ts-keyof-unknown':
    'Catches degenerate `keyof unknown` (`never`) expressions',
  'no-ts-noinfer-never': 'Catches degenerate `NoInfer<never>` wrappers',
  'no-ts-noinfer-of-noinfer':
    'Simplifies redundant nested `NoInfer<NoInfer<T>>` types',
  'no-ts-partial-never': 'Simplifies `Partial<never>` to `never`',
  'no-shift-by-zero-literal':
    'Replaces obscure `x << 0` / `x >> 0` shifts with explicit numeric conversion',
  'no-modulo-by-one-literal':
    'Catches constant-zero `x % 1` integer modulo bugs',
  'no-multiply-by-one-literal': 'Removes no-op `* 1` identity multiplications',
  'no-divide-by-one-literal': 'Removes no-op `/ 1` identity divisions',
})
