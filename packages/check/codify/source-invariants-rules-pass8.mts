/**
 * @file Pass 8 (Loops 141–160) authored-source Code-is-Law invariants:
 *   generic Array<T> type hygiene, cross-realm Buffer checks, weak symmetric
 *   cipher lockdown, direct `/promises` imports, private Node internal bans,
 *   and dead/redundant runtime expression guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass8SourceInvariantRuleId =
  | 'no-array-type-non-simple-brackets'
  | 'no-instanceof-buffer'
  | 'no-deprecated-ucs2-encoding'
  | 'no-weak-cipher-mode'
  | 'no-dot-promises-namespace'
  | 'no-undocumented-process-internals'
  | 'no-object-entries-from-entries-noop'
  | 'no-redundant-map-identity'
  | 'no-redundant-filter-always-true'
  | 'no-new-regexp-empty'
  | 'no-empty-switch-or-try'
  | 'no-duplicate-object-spread'
  | 'no-impossible-negative-length-or-abs'
  | 'no-string-split-limit-zero'
  | 'no-array-slice-same-bounds'
  | 'no-nested-new-error'
  | 'no-redundant-promise-ctor-wrap'
  | 'no-redundant-primitive-literal-cast'
  | 'no-array-flat-zero-or-double-case'
  | 'no-promise-then-null-onfulfilled'

export interface Pass8SourceInvariantRule {
  readonly id: Pass8SourceInvariantRuleId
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

function defPass8Rule(
  id: Pass8SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass8SourceInvariantRule {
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

export const PASS8_SOURCE_INVARIANT_RULES: readonly Pass8SourceInvariantRule[] =
  [
    defPass8Rule(
      'no-array-type-non-simple-brackets',
      'type-safety',
      /\b(?:Promise|Record|Readonly|Partial|Required|Omit|Pick|Map|Set)<[^>\n]+>\[\]/u,
      'Use `Array<T>` instead of `T[]` for generic or complex element types (e.g. `Array<Promise<void>>`).',
      'code',
      true,
    ),
    defPass8Rule(
      'no-instanceof-buffer',
      'type-safety',
      /\binstanceof\s+Buffer\b/u,
      'Avoid `instanceof Buffer` (fails across realms/VM contexts); use `Buffer.isBuffer()`.',
      'code',
      true,
    ),
    defPass8Rule(
      'no-deprecated-ucs2-encoding',
      'modern-node',
      /\.(?:toString|write|from)\s*\([^)\n]*['"]ucs-?2['"]/u,
      "Avoid legacy `'ucs2'`/`'ucs-2'` Buffer encoding alias; use `'utf16le'`.",
      'code-with-strings',
      true,
    ),
    defPass8Rule(
      'no-weak-cipher-mode',
      'security',
      /\bcreateCipheriv\s*\(\s*['"][^'"\n]*(?:ecb|des|rc4|bf)[^'"\n]*['"]/iu,
      'Avoid insecure ECB/DES/RC4/Blowfish symmetric ciphers; use authenticated `aes-256-gcm`.',
      'code-with-strings',
    ),
    defPass8Rule(
      'no-dot-promises-namespace',
      'modern-node',
      /\b(?:dns|timers|stream|readline)\.promises\b/u,
      'Import directly from `node:dns/promises`, `node:timers/promises`, `node:stream/promises`, or `node:readline/promises`.',
    ),
    defPass8Rule(
      'no-undocumented-process-internals',
      'security',
      /\bprocess\.(?:_debugProcess|_debugEnd|_startProfilerIdleNotifier|_stopProfilerIdleNotifier|_getActiveHandles|_getActiveRequests|_rawDebug)\s*\(/u,
      'Avoid private undocumented Node `process._*` internal methods.',
    ),
    defPass8Rule(
      'no-object-entries-from-entries-noop',
      'v8-perf',
      /\bObject\.fromEntries\s*\(\s*Object\.entries\s*\([^()\n]+\)\s*\)/u,
      'Avoid allocating entries in `Object.fromEntries(Object.entries(obj))`; use `{ ...obj }`.',
    ),
    defPass8Rule(
      'no-redundant-map-identity',
      'v8-perf',
      /\.map\s*\(\s*([A-Za-z_$][\w$]*)\s*=>\s*\1\s*\)/u,
      'Avoid redundant identity `.map(x => x)`; use `[...arr]` to clone.',
    ),
    defPass8Rule(
      'no-redundant-filter-always-true',
      'v8-perf',
      /\.filter\s*\(\s*\(?[^()\n]*\)?\s*=>\s*true\s*\)/u,
      'Avoid no-op `.filter(() => true)`; use `[...arr]` to clone.',
    ),
    defPass8Rule(
      'no-new-regexp-empty',
      'v8-perf',
      /\bnew\s+RegExp\s*\(\s*['"]['"]\s*\)/u,
      'Avoid empty `new RegExp("")`; use `/(?:)/` if an always-matching regex is intentional.',
      'code-with-strings',
    ),
    defPass8Rule(
      'no-empty-switch-or-try',
      'error-hygiene',
      /\bswitch\s*\([^)\n]+\)\s*\{\s*\}|\btry\s*\{\s*\}/u,
      'Remove empty `switch (...) {}` and `try {}` blocks.',
    ),
    defPass8Rule(
      'no-duplicate-object-spread',
      'error-hygiene',
      /\{\s*\.\.\.([A-Za-z_$][\w$]*)\s*,\s*\.\.\.\1\s*\}/u,
      'Remove duplicate object spread (`{ ...a, ...a }`).',
    ),
    defPass8Rule(
      'no-impossible-negative-length-or-abs',
      'type-safety',
      /\.length\s*<\s*0\b|\bMath\.abs\s*\([^)\n]+\)\s*<\s*0\b/u,
      '`.length < 0` and `Math.abs(x) < 0` are impossible and always false.',
    ),
    defPass8Rule(
      'no-string-split-limit-zero',
      'error-hygiene',
      /\.split\s*\([^,\n]+,\s*0\s*\)/u,
      '`.split(sep, 0)` always returns an empty array `[]`.',
    ),
    defPass8Rule(
      'no-array-slice-same-bounds',
      'error-hygiene',
      /\.slice\s*\(\s*(\d+)\s*,\s*\1\s*\)/u,
      '`.slice(n, n)` with identical bounds always returns an empty value.',
    ),
    defPass8Rule(
      'no-nested-new-error',
      'error-hygiene',
      /\bnew\s+(?:Type|Range|Syntax|Reference)?Error\s*\(\s*new\s+(?:Type|Range|Syntax|Reference)?Error\s*\(/u,
      'Avoid `new Error(new Error(...))` (coerces inner error to string); pass `{ cause }` instead.',
    ),
    defPass8Rule(
      'no-redundant-promise-ctor-wrap',
      'v8-perf',
      /\bnew\s+Promise\s*\(\s*(?:\(\s*resolve\s*\)|resolve)\s*=>\s*resolve\s*\(|\bnew\s+Promise\s*\(\s*\(\s*_\s*,\s*reject\s*\)\s*=>\s*reject\s*\(/u,
      'Use `Promise.resolve(...)` / `Promise.reject(...)` instead of a trivial `new Promise(...)` wrapper.',
    ),
    defPass8Rule(
      'no-redundant-primitive-literal-cast',
      'modern-node',
      /\bString\s*\(\s*['"][^'"\n]*['"]\s*\)|\bNumber\s*\(\s*\d+(?:\.\d+)?\s*\)/u,
      'Remove redundant `String("...")` / `Number(123)` wrapper around primitive literals.',
      'code-with-strings',
    ),
    defPass8Rule(
      'no-array-flat-zero-or-double-case',
      'v8-perf',
      /\.flat\s*\(\s*0\s*\)|\.toLowerCase\s*\(\s*\)\.toLowerCase\s*\(\s*\)|\.toUpperCase\s*\(\s*\)\.toUpperCase\s*\(\s*\)/u,
      'Remove no-op `.flat(0)` and duplicate `.toLowerCase().toLowerCase()` / `.toUpperCase().toUpperCase()` calls.',
    ),
    defPass8Rule(
      'no-promise-then-null-onfulfilled',
      'error-hygiene',
      /\.then\s*\(\s*(?:null|undefined)\s*,/u,
      'Use `.catch(onRejected)` instead of `.then(null, onRejected)` / `.then(undefined, onRejected)`.',
    ),
  ] as const

export const PASS8_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass8SourceInvariantRuleId, string>
> = Object.freeze({
  'no-array-type-non-simple-brackets':
    'Enforces readable `Array<T>` syntax for generic and complex element types',
  'no-instanceof-buffer':
    'Ensures cross-realm Buffer checks via `Buffer.isBuffer()`',
  'no-deprecated-ucs2-encoding':
    "Migrates legacy `'ucs2'`/`'ucs-2'` Buffer encodings to `'utf16le'`",
  'no-weak-cipher-mode':
    'Blocks insecure ECB/DES/RC4/Blowfish ciphers in `createCipheriv()`',
  'no-dot-promises-namespace':
    'Imports async Node modules directly from `node:*/promises` subpaths',
  'no-undocumented-process-internals':
    'Blocks private undocumented Node `process._*` internal calls',
  'no-object-entries-from-entries-noop':
    'Eliminates redundant `Object.fromEntries(Object.entries(x))` allocations',
  'no-redundant-map-identity':
    'Eliminates no-op `.map(x => x)` closure iterations',
  'no-redundant-filter-always-true':
    'Eliminates no-op `.filter(() => true)` array passes',
  'no-new-regexp-empty':
    'Blocks ambiguous empty `new RegExp("")` constructor calls',
  'no-empty-switch-or-try':
    'Removes dead empty `switch (...) {}` and `try {}` blocks',
  'no-duplicate-object-spread':
    'Catches accidental duplicate `{ ...a, ...a }` object spreads',
  'no-impossible-negative-length-or-abs':
    'Catches always-false `.length < 0` and `Math.abs(x) < 0` checks',
  'no-string-split-limit-zero': 'Catches always-empty `.split(sep, 0)` calls',
  'no-array-slice-same-bounds':
    'Catches always-empty `.slice(n, n)` calls with identical bounds',
  'no-nested-new-error':
    'Preserves structured error causes instead of `new Error(new Error(...))`',
  'no-redundant-promise-ctor-wrap':
    'Replaces trivial `new Promise(r => r(x))` wrappers with `Promise.resolve(x)`',
  'no-redundant-primitive-literal-cast':
    'Removes redundant `String("...")` and `Number(123)` literal wrappers',
  'no-array-flat-zero-or-double-case':
    'Removes no-op `.flat(0)` and duplicate `.toLowerCase()`/`.toUpperCase()` chains',
  'no-promise-then-null-onfulfilled':
    'Clarifies rejection handling with `.catch()` over `.then(null, fn)`',
})
