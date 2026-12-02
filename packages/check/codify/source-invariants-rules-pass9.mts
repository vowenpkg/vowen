/**
 * @file Pass 9 (Loops 161–180) authored-source Code-is-Law invariants:
 *   union Array<T> type hygiene, explicit parseInt radix, TypeScript assertion
 *   safety, allocation-free Promise/Set/Map/String/Math idioms, weak crypto
 *   PBKDF2/PKCS1 lockdown, and dynamic VM/Worker eval bans.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass9SourceInvariantRuleId =
  | 'no-array-type-union-brackets'
  | 'no-parseint-missing-radix'
  | 'no-double-semicolon'
  | 'no-as-const-then-as'
  | 'no-ts-as-never'
  | 'no-optional-chain-non-null-assert'
  | 'no-empty-interface-decl'
  | 'no-useless-promise-catch-rethrow'
  | 'no-promise-resolve-await'
  | 'no-empty-array-method-call'
  | 'no-string-repeat-zero-or-one'
  | 'no-string-pad-zero'
  | 'no-math-min-max-empty-or-int-round'
  | 'no-json-stringify-undefined'
  | 'no-object-freeze-primitive'
  | 'no-new-set-map-empty-array'
  | 'no-deprecated-path-or-fs-legacy'
  | 'no-private-stream-state-or-global-agent'
  | 'no-weak-crypto-pbkdf2-or-pkcs1'
  | 'no-vm-or-worker-eval-execution'

export interface Pass9SourceInvariantRule {
  readonly id: Pass9SourceInvariantRuleId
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

function defPass9Rule(
  id: Pass9SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass9SourceInvariantRule {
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

export const PASS9_SOURCE_INVARIANT_RULES: readonly Pass9SourceInvariantRule[] =
  [
    defPass9Rule(
      'no-array-type-union-brackets',
      'type-safety',
      /\([^()\n|]+\|[^()\n]+\)\[\]/u,
      'Use `Array<A | B>` instead of `(A | B)[]` for union element array types.',
      'code-with-strings',
      true,
    ),
    defPass9Rule(
      'no-parseint-missing-radix',
      'type-safety',
      /\bNumber\.parseInt\s*\(\s*[^(),\n]+\s*\)/u,
      'Always pass an explicit radix to `Number.parseInt(value, 10)`.',
      'code',
      true,
    ),
    defPass9Rule(
      'no-double-semicolon',
      'tooling',
      /;;[ \t]*$/mu,
      'Remove stray double semicolon (`;;`).',
      'code',
      true,
    ),
    defPass9Rule(
      'no-as-const-then-as',
      'type-safety',
      /\bas\s+const\s+as\b/u,
      'Avoid contradictory `as const as T` chained type assertions.',
    ),
    defPass9Rule(
      'no-ts-as-never',
      'type-safety',
      /\bas\s+never\b/u,
      'Avoid `as never` type-system bypass assertions; narrow types properly.',
    ),
    defPass9Rule(
      'no-optional-chain-non-null-assert',
      'type-safety',
      /\?\.[A-Za-z_$][\w$]*!(?!=)/u,
      'Avoid `obj?.prop!` (contradicts optional chaining and fails when `obj` is nullish).',
    ),
    defPass9Rule(
      'no-empty-interface-decl',
      'type-safety',
      /\binterface\s+[A-Za-z_$][\w$]*\s*\{\s*\}/u,
      'Empty `interface {}` matches any non-nullish value in TypeScript; use `Record<string, never>` or a concrete type.',
    ),
    defPass9Rule(
      'no-useless-promise-catch-rethrow',
      'error-hygiene',
      /\.catch\s*\(\s*([A-Za-z_$][\w$]*)\s*=>\s*\{\s*throw\s+\1\s*;?\s*\}\s*\)/u,
      'Remove no-op `.catch(err => { throw err })` handlers.',
    ),
    defPass9Rule(
      'no-promise-resolve-await',
      'v8-perf',
      /\bPromise\.(?:resolve|reject)\s*\(\s*await\b/u,
      'Avoid redundant `Promise.resolve(await x)` microtask wrapper; return `x` or `await x` directly.',
    ),
    defPass9Rule(
      'no-empty-array-method-call',
      'v8-perf',
      /\[\s*\]\.(?:every|some|map|filter|reduce|find)\s*\(/u,
      'Remove dead iteration method calls on empty array literals (`[].map(...)`).',
    ),
    defPass9Rule(
      'no-string-repeat-zero-or-one',
      'v8-perf',
      /\.repeat\s*\(\s*[01]\s*\)/u,
      '`.repeat(0)` is always `""` and `.repeat(1)` is a no-op.',
    ),
    defPass9Rule(
      'no-string-pad-zero',
      'v8-perf',
      /\.pad(?:Start|End)\s*\(\s*0\b/u,
      '`.padStart(0)` / `.padEnd(0)` is always a no-op.',
    ),
    defPass9Rule(
      'no-math-min-max-empty-or-int-round',
      'v8-perf',
      /\bMath\.(?:min|max)\s*\(\s*\)|\bMath\.(?:floor|ceil|round|trunc)\s*\(\s*\d+\s*\)/u,
      'Avoid empty `Math.min()`/`Math.max()` and no-op rounding on integer literals.',
    ),
    defPass9Rule(
      'no-json-stringify-undefined',
      'error-hygiene',
      /\bJSON\.stringify\s*\(\s*undefined\s*\)/u,
      '`JSON.stringify(undefined)` returns `undefined`, not valid JSON text.',
    ),
    defPass9Rule(
      'no-object-freeze-primitive',
      'modern-node',
      /\bObject\.(?:freeze|seal)\s*\(\s*(?:['"`][^'"`\n]*['"`]|\d+|true|false|null|undefined)\s*\)/u,
      'Primitives are already immutable; remove no-op `Object.freeze()`/`Object.seal()` on literals.',
      'code-with-strings',
    ),
    defPass9Rule(
      'no-new-set-map-empty-array',
      'v8-perf',
      /\bnew\s+(?:Set|Map)\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new Set()` / `new Map()` instead of allocating an empty `[]` argument.',
    ),
    defPass9Rule(
      'no-deprecated-path-or-fs-legacy',
      'modern-node',
      /\bpath\._makeLong\s*\(|\bfs\.(?:lchmod|lchmodSync|lchown|lchownSync)\s*\(|\b(?:fs\.)?watchFile\s*\(/u,
      'Avoid deprecated `path._makeLong()`, `fs.lchmod`/`lchown`, and polling `fs.watchFile()` (use `fs.watch()`).',
    ),
    defPass9Rule(
      'no-private-stream-state-or-global-agent',
      'modern-node',
      /\._(?:writableState|readableState)\b|\bhttps?\.globalAgent\.maxSockets\s*=/u,
      'Avoid internal stream `._writableState`/`._readableState` properties and global `http.globalAgent.maxSockets` mutation.',
    ),
    defPass9Rule(
      'no-weak-crypto-pbkdf2-or-pkcs1',
      'security',
      /\bpbkdf2(?:Sync)?\s*\([^)\n]*['"](?:md5|MD5|sha1|SHA1)['"]|\bRSA_PKCS1_PADDING\b/u,
      'Avoid weak MD5/SHA1 PBKDF2 digests and vulnerable `RSA_PKCS1_PADDING`; use SHA-256+ and OAEP.',
      'code-with-strings',
    ),
    defPass9Rule(
      'no-vm-or-worker-eval-execution',
      'security',
      /\bvm\.(?:runInThisContext|runInNewContext|runInContext|compileFunction)\s*\(|\bnew\s+Worker\s*\([^)\n]*\beval\s*:\s*true\b/u,
      'Avoid dynamic `vm.runIn*()` and `new Worker(..., { eval: true })` arbitrary code execution.',
    ),
  ] as const

export const PASS9_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass9SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-type-union-brackets':
    'Enforces readable `Array<A | B>` syntax for union array types',
  'no-parseint-missing-radix':
    'Prevents octal/hex misparsing via explicit `Number.parseInt(x, 10)` radix',
  'no-double-semicolon': 'Removes stray double semicolons from authored source',
  'no-as-const-then-as':
    'Eliminates contradictory `as const as T` type-assertion chains',
  'no-ts-as-never':
    'Blocks `as never` type-system bypasses in favor of proper narrowing',
  'no-optional-chain-non-null-assert':
    'Prevents runtime nullish crashes from contradictory `obj?.prop!` expressions',
  'no-empty-interface-decl':
    'Blocks overly broad empty `interface {}` declarations',
  'no-useless-promise-catch-rethrow':
    'Removes no-op `.catch(err => { throw err })` promise handlers',
  'no-promise-resolve-await':
    'Eliminates redundant `Promise.resolve(await x)` microtask allocations',
  'no-empty-array-method-call':
    'Removes dead iteration method calls on empty array literals',
  'no-string-repeat-zero-or-one':
    'Eliminates no-op `.repeat(0)` and `.repeat(1)` string calls',
  'no-string-pad-zero':
    'Eliminates no-op `.padStart(0)` and `.padEnd(0)` calls',
  'no-math-min-max-empty-or-int-round':
    'Catches empty `Math.min()`/`Math.max()` and redundant integer rounding',
  'no-json-stringify-undefined':
    'Prevents invalid `undefined` output from `JSON.stringify(undefined)`',
  'no-object-freeze-primitive':
    'Removes no-op `Object.freeze()`/`Object.seal()` calls on primitive literals',
  'no-new-set-map-empty-array':
    'Eliminates throwaway `[]` allocations in `new Set([])` / `new Map([])`',
  'no-deprecated-path-or-fs-legacy':
    'Blocks deprecated `path._makeLong`, `fs.lchmod`, and polling `fs.watchFile`',
  'no-private-stream-state-or-global-agent':
    'Blocks private stream state access and global HTTP agent mutation',
  'no-weak-crypto-pbkdf2-or-pkcs1':
    'Blocks weak MD5/SHA1 PBKDF2 key derivation and `RSA_PKCS1_PADDING`',
  'no-vm-or-worker-eval-execution':
    'Blocks dynamic `vm.runIn*` and `Worker({ eval: true })` code execution',
})
