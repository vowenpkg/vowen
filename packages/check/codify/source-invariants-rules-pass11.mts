/**
 * @file Pass 11 (Loops 201–220) authored-source Code-is-Law invariants:
 *   UTF-16-safe string iteration, boxed TypeScript wrapper bans, canonical
 *   Node `'utf8'` encoding, Reflect.deleteProperty & `__proto__` guards,
 *   domain/non-iterable runtime crash prevention, and legacy Node API removal.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass11SourceInvariantRuleId =
  | 'no-string-split-empty'
  | 'no-ts-boxed-wrapper-type'
  | 'no-ts-function-type'
  | 'no-utf8-hyphen-node-encoding'
  | 'no-deprecated-zlib-strategy-constants'
  | 'no-indexof-nan'
  | 'no-boolean-constructor-literal'
  | 'no-reflect-delete-property-deopt'
  | 'no-object-defineproperty-proto'
  | 'no-number-constructor-nan-undefined'
  | 'no-array-isarray-constant-literal'
  | 'no-object-keys-empty-literal'
  | 'no-json-parse-trivial-literal'
  | 'no-math-domain-negative-literal'
  | 'no-promise-combinator-non-iterable'
  | 'no-collection-ctor-non-iterable'
  | 'no-regexp-test-missing-arg'
  | 'no-bigint-float-literal'
  | 'no-deprecated-node-tty-crypto-http-legacy'
  | 'no-console-clear-or-negative-timer'

export interface Pass11SourceInvariantRule {
  readonly id: Pass11SourceInvariantRuleId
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

function defPass11Rule(
  id: Pass11SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass11SourceInvariantRule {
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

export const PASS11_SOURCE_INVARIANT_RULES: readonly Pass11SourceInvariantRule[] =
  [
    defPass11Rule(
      'no-string-split-empty',
      'v8-perf',
      /\.split\s*\(\s*['"]['"]\s*\)/u,
      "Avoid `.split('')` (breaks UTF-16 surrogate pairs and allocates 1-char arrays); use `[...str]` or `.replace(...)`.",
      'code-with-strings',
    ),
    defPass11Rule(
      'no-ts-boxed-wrapper-type',
      'type-safety',
      /(?:\b(?:const|let|type|interface)\s+[A-Za-z_$][\w$]*|[(,]\s*[A-Za-z_$][\w$]*\??|\))\s*:\s*(?:String|Number|Boolean|Symbol|Object)\b(?!\s*[.(<])/u,
      'Use lowercase primitive TypeScript types (`string`, `number`, `boolean`, `symbol`, `object`) instead of boxed wrapper types.',
      'code',
      true,
    ),
    defPass11Rule(
      'no-ts-function-type',
      'type-safety',
      /(?:\b(?:const|let|type|interface)\s+[A-Za-z_$][\w$]*|[(,]\s*[A-Za-z_$][\w$]*\??|\))\s*:\s*Function\b(?!\s*[.(<])/u,
      'Avoid untyped `Function` annotation; declare an explicit function signature.',
    ),
    defPass11Rule(
      'no-utf8-hyphen-node-encoding',
      'modern-node',
      /(?:\bBuffer\.from|\b(?:read|write|append)File(?:Sync)?|\.toString)\s*\([^)\n]*['"]utf-8['"]/u,
      "Use canonical `'utf8'` encoding in Node filesystem and Buffer APIs.",
      'code-with-strings',
      true,
    ),
    defPass11Rule(
      'no-deprecated-zlib-strategy-constants',
      'modern-node',
      /\bzlib\.(?:Z_FIXED|Z_RLE|Z_HUFFMAN_ONLY|Z_FILTERED|Z_DEFAULT_STRATEGY)\b/u,
      'Use `zlib.constants.Z_*` instead of deprecated top-level `zlib.Z_*` strategy constants.',
      'code',
      true,
    ),
    defPass11Rule(
      'no-indexof-nan',
      'type-safety',
      /\.indexOf\s*\(\s*NaN\s*\)/u,
      '`.indexOf(NaN)` uses `===` and always returns `-1`; use `.includes(NaN)` or `Number.isNaN()`.',
    ),
    defPass11Rule(
      'no-boolean-constructor-literal',
      'modern-node',
      /\bBoolean\s*\(\s*(?:true|false|null|undefined|0|1)\s*\)/u,
      'Replace constant `Boolean(...)` literal calls directly with `true` or `false`.',
      'code',
      true,
    ),
    defPass11Rule(
      'no-reflect-delete-property-deopt',
      'v8-perf',
      /\bReflect\.deleteProperty\s*\(/u,
      'Avoid `Reflect.deleteProperty()` on plain objects (V8 hidden-class deopt); use object rest destructuring or a `Map`.',
    ),
    defPass11Rule(
      'no-object-defineproperty-proto',
      'security',
      /\bObject\.defineProperty\s*\([^,\n]+,\s*['"]__proto__['"]/u,
      "Do not mutate object prototypes via `Object.defineProperty(obj, '__proto__', ...)`.",
      'code-with-strings',
    ),
    defPass11Rule(
      'no-number-constructor-nan-undefined',
      'type-safety',
      /\bNumber\s*\(\s*(?:NaN|undefined)\s*\)/u,
      '`Number(NaN)` and `Number(undefined)` always evaluate to `NaN`.',
    ),
    defPass11Rule(
      'no-array-isarray-constant-literal',
      'type-safety',
      /\bArray\.isArray\s*\(\s*(?:\[|\{|null|undefined|true|false|\d+)/u,
      '`Array.isArray()` on a constant literal is always statically known.',
    ),
    defPass11Rule(
      'no-object-keys-empty-literal',
      'v8-perf',
      /\bObject\.(?:keys|values|entries)\s*\(\s*(?:\{\s*\}|\[\s*\])\s*\)/u,
      '`Object.keys({})`/`Object.values([])`/`Object.entries({})` always return `[]`.',
    ),
    defPass11Rule(
      'no-json-parse-trivial-literal',
      'v8-perf',
      /\bJSON\.parse\s*\(\s*['"](?:null|true|false|\{\}|\[\])['"]\s*\)/u,
      'Avoid `JSON.parse()` on trivial constant literals (`null`, `true`, `false`, `{}`, `[]`).',
      'code-with-strings',
    ),
    defPass11Rule(
      'no-math-domain-negative-literal',
      'error-hygiene',
      /\bMath\.(?:sqrt|log|log2|log10)\s*\(\s*-\d/u,
      '`Math.sqrt(-n)` and `Math.log(-n)` on negative literals always produce `NaN`.',
    ),
    defPass11Rule(
      'no-promise-combinator-non-iterable',
      'type-safety',
      /\bPromise\.(?:all|allSettled|any)\s*\(\s*(?:null|undefined|\d+|true|false)\s*\)/u,
      'Passing a non-iterable primitive to `Promise.all`/`allSettled`/`any` always rejects with `TypeError`.',
    ),
    defPass11Rule(
      'no-collection-ctor-non-iterable',
      'type-safety',
      /\bnew\s+(?:Set|Map)\s*\(\s*(?:\d+|true|false)\s*\)/u,
      'Passing a number or boolean to `new Set()`/`new Map()` throws `TypeError` at runtime.',
    ),
    defPass11Rule(
      'no-regexp-test-missing-arg',
      'error-hygiene',
      /\.test\s*\(\s*\)/u,
      "Calling `.test()` with no arguments coerces `undefined` to `'undefined'`.",
    ),
    defPass11Rule(
      'no-bigint-float-literal',
      'error-hygiene',
      /\bBigInt\s*\(\s*\d+\.\d+\s*\)/u,
      '`BigInt()` with a non-integer float literal throws `RangeError` at runtime.',
    ),
    defPass11Rule(
      'no-deprecated-node-tty-crypto-http-legacy',
      'modern-node',
      /\btty\.setRawMode\s*\(|\bcrypto\.(?:setEngine|getFips)\s*\(|\bhttp\.STATUS_CODES\s*\[[^\]]+\]\s*=/u,
      'Avoid removed `tty.setRawMode()`, deprecated `crypto.setEngine`/`getFips`, and mutating `http.STATUS_CODES`.',
    ),
    defPass11Rule(
      'no-console-clear-or-negative-timer',
      'tooling',
      /\bconsole\.clear\s*\(|\bset(?:Timeout|Interval)\s*\([^,\n]+,\s*-\d+\s*\)|\bprocess\.exit\s*\(\s*['"][^'"]*['"]\s*\)/u,
      'Avoid `console.clear()`, negative timer delays, and string arguments to `process.exit()`.',
      'code-with-strings',
    ),
  ] as const

export const PASS11_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass11SourceInvariantRuleId, string>
> = Object.freeze({
  'no-string-split-empty':
    "Prevents UTF-16 surrogate splitting and 1-char array churn from `.split('')`",
  'no-ts-boxed-wrapper-type':
    'Enforces lowercase primitive TypeScript types over boxed wrapper types',
  'no-ts-function-type':
    'Replaces untyped `Function` annotations with explicit callable signatures',
  'no-utf8-hyphen-node-encoding':
    "Standardizes Node filesystem and Buffer calls on canonical `'utf8'`",
  'no-deprecated-zlib-strategy-constants':
    'Migrates deprecated top-level `zlib.Z_*` strategy constants to `zlib.constants.*`',
  'no-indexof-nan':
    'Prevents always-negative `.indexOf(NaN)` lookups via `.includes(NaN)`',
  'no-boolean-constructor-literal':
    'Replaces constant `Boolean(...)` literal calls with `true` / `false`',
  'no-reflect-delete-property-deopt':
    'Prevents V8 hidden-class dictionary deopts from `Reflect.deleteProperty()`',
  'no-object-defineproperty-proto':
    "Blocks prototype mutation via `Object.defineProperty(obj, '__proto__', ...)`",
  'no-number-constructor-nan-undefined':
    'Catches constant `NaN` evaluations from `Number(NaN)` / `Number(undefined)`',
  'no-array-isarray-constant-literal':
    'Removes constant-outcome `Array.isArray(...)` checks on literals',
  'no-object-keys-empty-literal':
    'Eliminates trivial `Object.keys({})` / `Object.entries([])` allocations',
  'no-json-parse-trivial-literal':
    'Avoids JSON parser invocations on trivial constant string literals',
  'no-math-domain-negative-literal':
    'Catches negative-domain `Math.sqrt`/`Math.log` calls that always yield `NaN`',
  'no-promise-combinator-non-iterable':
    'Prevents guaranteed `TypeError` rejections in `Promise.all`/`any`/`allSettled`',
  'no-collection-ctor-non-iterable':
    'Prevents runtime `TypeError` crashes from non-iterable `new Set`/`Map` args',
  'no-regexp-test-missing-arg':
    "Catches missing-argument `regex.test()` calls that test `'undefined'`",
  'no-bigint-float-literal':
    'Prevents guaranteed `RangeError` crashes from `BigInt(float)` literals',
  'no-deprecated-node-tty-crypto-http-legacy':
    'Blocks removed `tty.setRawMode`, deprecated `crypto.setEngine`, and `http.STATUS_CODES` mutation',
  'no-console-clear-or-negative-timer':
    'Blocks `console.clear()`, negative timer delays, and string `process.exit()` codes',
})
