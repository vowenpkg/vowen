/**
 * @file Pass 7 (Loops 121–140) authored-source Code-is-Law invariants: holey
 *   generic Array constructor prevention, allocation-free search/find/match
 *   idioms, self-comparison & self-assignment traps, microtask/timer hygiene,
 *   and removed legacy Node API lockdown.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass7SourceInvariantRuleId =
  | 'no-generic-new-array'
  | 'no-filter-index-zero'
  | 'no-match-in-if-condition'
  | 'no-string-search-boolean'
  | 'no-boolean-call-in-condition'
  | 'no-await-promise-resolve'
  | 'no-self-comparison'
  | 'no-self-assignment'
  | 'no-util-inherits'
  | 'no-deprecated-http-create-client'
  | 'no-deprecated-tls-secure-pair'
  | 'no-deprecated-zlib-constants'
  | 'no-deprecated-os-network-interfaces'
  | 'no-deprecated-process-legacy'
  | 'no-deprecated-crypto-legacy'
  | 'no-deprecated-slow-buffer'
  | 'no-deprecated-timers-enroll'
  | 'no-empty-buffer-concat'
  | 'no-zero-delay-setinterval'
  | 'no-legacy-numeric-octal-or-push-apply'

export interface Pass7SourceInvariantRule {
  readonly id: Pass7SourceInvariantRuleId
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

function defPass7Rule(
  id: Pass7SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass7SourceInvariantRule {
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

export const PASS7_SOURCE_INVARIANT_RULES: readonly Pass7SourceInvariantRule[] =
  [
    defPass7Rule(
      'no-generic-new-array',
      'v8-perf',
      /\bnew\s+Array\s*<[^>\n]+>\s*\(/u,
      'Avoid holey `new Array<T>(n)` constructors; use `Array.from({ length: n })` or a typed array literal.',
      'code',
      true,
    ),
    defPass7Rule(
      'no-filter-index-zero',
      'v8-perf',
      /\.filter\s*\((?:[^()\n]|\([^()\n]*\))+\)\s*\[\s*0\s*\]/u,
      'Avoid allocating a full filtered array with `.filter(...)[0]`; use `.find(...)`.',
    ),
    defPass7Rule(
      'no-match-in-if-condition',
      'v8-perf',
      /\bif\s*\(\s*!?[A-Za-z_$][\w$.]*\.match\s*\(\s*\/[^/\n]+\/[a-z]*\s*\)\s*\)/u,
      'Avoid allocating a match array in `if (str.match(/.../))`; use `/.../.test(str)`.',
      'source',
    ),
    defPass7Rule(
      'no-string-search-boolean',
      'v8-perf',
      /\.search\s*\((?:[^()\n]|\([^()\n]*\))+\)\s*(?:[!=]==\s*-1|>=\s*0|<\s*0)/u,
      'Use `/re/.test(str)` or `str.includes(...)` instead of `.search(...) !== -1` / `>= 0` / `< 0`.',
      'source',
    ),
    defPass7Rule(
      'no-boolean-call-in-condition',
      'modern-node',
      /\b(?:if|while)\s*\(\s*Boolean\s*\(/u,
      'Remove redundant `Boolean(...)` cast inside `if`/`while` boolean conditions.',
    ),
    defPass7Rule(
      'no-await-promise-resolve',
      'v8-perf',
      /\bawait\s+Promise\.resolve\s*\(/u,
      'Avoid redundant `await Promise.resolve(x)`; use `x` directly or `await x`.',
    ),
    defPass7Rule(
      'no-self-comparison',
      'type-safety',
      /(?<![.\w$])([A-Za-z_$][\w$]*)\s*(?:===|!==|<=?|>=?)\s*\1(?![.\w$(])/u,
      'Self-comparison (`x === x` / `x !== x` / `x < x`) is always constant or a NaN bug; use `Number.isNaN()`.',
    ),
    defPass7Rule(
      'no-self-assignment',
      'error-hygiene',
      /^[ \t]*([A-Za-z_$][\w$]*)\s*=\s*\1\s*;?[ \t]*$/mu,
      'Remove no-op self-assignment (`x = x`).',
    ),
    defPass7Rule(
      'no-util-inherits',
      'modern-node',
      /\butil\.inherits\s*\(/u,
      'Avoid legacy `util.inherits()` prototype mutation; use ES `class ... extends ...`.',
    ),
    defPass7Rule(
      'no-deprecated-http-create-client',
      'modern-node',
      /\bhttps?\.createClient\s*\(|\.writeHeader\s*\(/u,
      'Avoid removed `http.createClient()` and deprecated `.writeHeader()`; use `fetch()`, `http.request()`, or `.writeHead()`.',
    ),
    defPass7Rule(
      'no-deprecated-tls-secure-pair',
      'security',
      /\btls\.createSecurePair\s*\(/u,
      'Avoid removed `tls.createSecurePair()`; use `new tls.TLSSocket()`.',
    ),
    defPass7Rule(
      'no-deprecated-zlib-constants',
      'modern-node',
      /\bzlib\.Z_(?:NO_FLUSH|SYNC_FLUSH|FULL_FLUSH|FINISH|OK|BEST_SPEED|BEST_COMPRESSION|DEFAULT_COMPRESSION)\b/u,
      'Use `zlib.constants.Z_*` instead of deprecated top-level `zlib.Z_*` constants.',
      'code',
      true,
    ),
    defPass7Rule(
      'no-deprecated-os-network-interfaces',
      'modern-node',
      /\bos\.getNetworkInterfaces\s*\(/u,
      'Removed `os.getNetworkInterfaces()` throws at runtime; use `os.networkInterfaces()`.',
      'code',
      true,
    ),
    defPass7Rule(
      'no-deprecated-process-legacy',
      'modern-node',
      /\bprocess\.(?:assert|openStdin|reallyExit)\s*\(|\bprocess\.EventEmitter\b/u,
      'Avoid removed legacy `process.assert`/`openStdin`/`reallyExit`/`EventEmitter` APIs.',
    ),
    defPass7Rule(
      'no-deprecated-crypto-legacy',
      'security',
      /\bcrypto\.(?:createCredentials|prng|rng)\s*\(|\bcrypto\.DEFAULT_ENCODING\b/u,
      'Avoid deprecated `crypto.createCredentials`/`prng`/`rng`/`DEFAULT_ENCODING`; use `tls.createSecureContext` / `randomBytes`.',
    ),
    defPass7Rule(
      'no-deprecated-slow-buffer',
      'security',
      /\b(?:new\s+|Buffer\.)?SlowBuffer\s*\(/u,
      'Avoid deprecated `SlowBuffer` (uninitialized memory exposure); use `Buffer.alloc()`.',
    ),
    defPass7Rule(
      'no-deprecated-timers-enroll',
      'modern-node',
      /\btimers\.(?:enroll|unenroll|active)\s*\(/u,
      'Avoid removed internal `timers.enroll`/`unenroll`/`active` APIs; use standard `setTimeout`/`clearTimeout`.',
    ),
    defPass7Rule(
      'no-empty-buffer-concat',
      'v8-perf',
      /\bBuffer\.concat\s*\(\s*\[\s*\]\s*\)/u,
      'Use `Buffer.alloc(0)` instead of `Buffer.concat([])`.',
    ),
    defPass7Rule(
      'no-zero-delay-setinterval',
      'v8-perf',
      /\bsetInterval\s*\([^,\n]+,\s*0\s*\)/u,
      'Avoid busy-loop `setInterval(fn, 0)` CPU spin; use an explicit delay or event-driven scheduling.',
    ),
    defPass7Rule(
      'no-legacy-numeric-octal-or-push-apply',
      'modern-node',
      /(?<![\w.$])0[0-7]{2,}\b|\.push\.apply\s*\(|\bPromise\.reject\s*\(\s*\)/u,
      'Avoid legacy octal literals (`0755`), `.push.apply(...)`, and reasonless `Promise.reject()`.',
    ),
  ] as const

export const PASS7_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass7SourceInvariantRuleId, string>
> = Object.freeze({
  'no-generic-new-array':
    'Eliminates holey `new Array<T>(n)` allocations via `Array.from({ length })`',
  'no-filter-index-zero':
    'Eliminates full array allocations in `.filter(...)[0]` via `.find(...)`',
  'no-match-in-if-condition':
    'Eliminates `RegExpMatchArray` allocations in `if (s.match(/.../))` via `.test()`',
  'no-string-search-boolean':
    'Replaces `.search(...) !== -1` with direct `.test()` / `.includes()` checks',
  'no-boolean-call-in-condition':
    'Removes redundant `Boolean(...)` wrappers inside `if`/`while` conditions',
  'no-await-promise-resolve':
    'Eliminates extra microtask and Promise allocation from `await Promise.resolve()`',
  'no-self-comparison':
    'Catches tautological or NaN-masking `x === x` self-comparison bugs',
  'no-self-assignment': 'Catches accidental no-op `x = x` self-assignments',
  'no-util-inherits':
    'Uses native ES `class ... extends` over prototype-mutating `util.inherits()`',
  'no-deprecated-http-create-client':
    'Blocks removed `http.createClient()` and deprecated `.writeHeader()` calls',
  'no-deprecated-tls-secure-pair':
    'Blocks removed `tls.createSecurePair()` in favor of `tls.TLSSocket`',
  'no-deprecated-zlib-constants':
    'Migrates deprecated top-level `zlib.Z_*` constants to `zlib.constants.*`',
  'no-deprecated-os-network-interfaces':
    'Prevents runtime errors from removed `os.getNetworkInterfaces()`',
  'no-deprecated-process-legacy':
    'Blocks removed `process.assert`, `process.openStdin`, and `process.reallyExit`',
  'no-deprecated-crypto-legacy':
    'Blocks deprecated `crypto.createCredentials`, `prng`, `rng`, and `DEFAULT_ENCODING`',
  'no-deprecated-slow-buffer':
    'Eliminates uninitialized memory exposure from deprecated `SlowBuffer`',
  'no-deprecated-timers-enroll':
    'Blocks removed internal `timers.enroll`/`unenroll`/`active` helpers',
  'no-empty-buffer-concat':
    'Replaces `Buffer.concat([])` overhead with `Buffer.alloc(0)`',
  'no-zero-delay-setinterval':
    'Prevents CPU-spinning busy loops from `setInterval(fn, 0)`',
  'no-legacy-numeric-octal-or-push-apply':
    'Blocks legacy octal literals, `.push.apply()`, and reasonless `Promise.reject()`',
})
