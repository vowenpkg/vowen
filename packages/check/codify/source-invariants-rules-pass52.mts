/**
 * @file Pass 52 (Loops 1,021–1,040) authored-source Code-is-Law invariants:
 *   Node 26 Buffer empty-alloc no-ops, negative file-descriptor FS ops,
 *   empty `URLSearchParams`/`path.relative`/`crc32`, `crypto.hash('')`,
 *   `util.isDeepStrictEqual`/`util.types`, `events.on`/`once`/listeners,
 *   empty `zlib` sync compression, and negative monotonic clock checks.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass52SourceInvariantRuleId =
  | 'no-buffer-from-empty-buffer-alloc'
  | 'no-buffer-alloc-zero-search'
  | 'no-buffer-alloc-zero-swap'
  | 'no-buffer-alloc-zero-copy'
  | 'no-fs-negative-fd-ops'
  | 'no-url-searchparams-empty-tostring'
  | 'no-url-searchparams-empty-lookup'
  | 'no-path-relative-empty-empty'
  | 'no-zlib-crc32-empty-buffer'
  | 'no-crypto-oneshot-hash-empty-algo'
  | 'no-util-isdeepstrictequal-self-ident'
  | 'no-util-types-check-primitive-lit'
  | 'no-events-geteventlisteners-non-emitter'
  | 'no-events-once-empty-event-name'
  | 'no-events-on-empty-event-name'
  | 'no-zlib-sync-empty-buffer-alloc'
  | 'no-process-hrtime-bigint-negative-cmp'
  | 'no-performance-now-negative-cmp'
  | 'no-date-now-negative-cmp'
  | 'no-os-uptime-memory-negative-cmp'

export interface Pass52SourceInvariantRule {
  readonly id: Pass52SourceInvariantRuleId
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

function defPass52Rule(
  id: Pass52SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass52SourceInvariantRule {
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

export const PASS52_SOURCE_INVARIANT_RULES: readonly Pass52SourceInvariantRule[] =
  [
    defPass52Rule(
      'no-buffer-from-empty-buffer-alloc',
      'v8-perf',
      /\bBuffer\.from\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/u,
      'Use `Buffer.alloc(0)` directly instead of copying `Buffer.from(Buffer.alloc(0))`.',
      'code',
      true,
    ),
    defPass52Rule(
      'no-buffer-alloc-zero-search',
      'v8-perf',
      /\bBuffer\.alloc\s*\(\s*0\s*\)\.(?:indexOf|lastIndexOf|includes)\s*\(/u,
      'Searching an empty `Buffer.alloc(0)` always returns `-1` or `false`.',
    ),
    defPass52Rule(
      'no-buffer-alloc-zero-swap',
      'v8-perf',
      /\bBuffer\.alloc\s*\(\s*0\s*\)\.swap(?:16|32|64)\s*\(\s*\)/u,
      'Calling `.swap16()`/`.swap32()`/`.swap64()` on `Buffer.alloc(0)` is always a no-op.',
    ),
    defPass52Rule(
      'no-buffer-alloc-zero-copy',
      'v8-perf',
      /\bBuffer\.alloc\s*\(\s*0\s*\)\.copy\s*\(/u,
      'Calling `.copy()` on `Buffer.alloc(0)` always copies `0` bytes.',
    ),
    defPass52Rule(
      'no-fs-negative-fd-ops',
      'error-hygiene',
      /\b(?:fstat|fsync|fdatasync|fchmod|fchown|futimes|close)(?:Sync)?\s*\(\s*-\d+\s*[,)]/u,
      'Passing a negative file descriptor literal always fails with `EBADF` or `ERR_OUT_OF_RANGE`.',
    ),
    defPass52Rule(
      'no-url-searchparams-empty-tostring',
      'v8-perf',
      /\bnew\s+URLSearchParams\s*\(\s*\)\.toString\s*\(\s*\)/u,
      "`new URLSearchParams().toString()` always evaluates to `''`.",
      'code',
      true,
    ),
    defPass52Rule(
      'no-url-searchparams-empty-lookup',
      'v8-perf',
      /\bnew\s+URLSearchParams\s*\(\s*\)\.(?:get|has|getAll)\s*\(/u,
      'Querying a freshly allocated empty `new URLSearchParams()` always misses.',
    ),
    defPass52Rule(
      'no-path-relative-empty-empty',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?relative\s*\(\s*['"]['"]\s*,\s*['"]['"]\s*\)/u,
      "`path.relative('', '')` always evaluates to `''`.",
      'code-with-strings',
      true,
    ),
    defPass52Rule(
      'no-zlib-crc32-empty-buffer',
      'v8-perf',
      /\bcrc32\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/u,
      '`crc32(Buffer.alloc(0))` always evaluates to `0`.',
      'code',
      true,
    ),
    defPass52Rule(
      'no-crypto-oneshot-hash-empty-algo',
      'error-hygiene',
      /\bcrypto\.hash\s*\(\s*['"]['"]\s*,/u,
      "`crypto.hash('', data)` with an empty algorithm always throws.",
      'code-with-strings',
    ),
    defPass52Rule(
      'no-util-isdeepstrictequal-self-ident',
      'error-hygiene',
      /\bisDeepStrictEqual\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/u,
      '`isDeepStrictEqual(x, x)` comparing an identifier to itself is always `true`.',
    ),
    defPass52Rule(
      'no-util-types-check-primitive-lit',
      'error-hygiene',
      /\butil\.types\.is(?:Date|RegExp|Promise|Map|Set|Uint8Array|ArrayBuffer|DataView|Proxy|WeakMap|WeakSet)\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`util.types.is*()` on a primitive literal is always `false`.',
      'code-with-strings',
    ),
    defPass52Rule(
      'no-events-geteventlisteners-non-emitter',
      'error-hygiene',
      /\bgetEventListeners\s*\(\s*(?:null|undefined|true|false|\d+|['"][^'"\n]*['"])\s*,/u,
      '`getEventListeners()` requires an `EventEmitter` or `EventTarget` (throws on primitives).',
      'code-with-strings',
    ),
    defPass52Rule(
      'no-events-once-empty-event-name',
      'error-hygiene',
      /\bevents\.once\s*\([^,\n]+,\s*['"]['"]\s*[,)]/u,
      "Avoid awaiting `events.once(emitter, '')` with an empty event name.",
      'code-with-strings',
    ),
    defPass52Rule(
      'no-events-on-empty-event-name',
      'error-hygiene',
      /\bevents\.on\s*\([^,\n]+,\s*['"]['"]\s*[,)]/u,
      "Avoid iterating `events.on(emitter, '')` with an empty event name.",
      'code-with-strings',
    ),
    defPass52Rule(
      'no-zlib-sync-empty-buffer-alloc',
      'v8-perf',
      /\b(?:gzip|gunzip|deflate|inflate|brotliCompress|brotliDecompress)Sync\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/u,
      'Avoid running synchronous zlib compression/decompression on a constant empty `Buffer.alloc(0)`.',
    ),
    defPass52Rule(
      'no-process-hrtime-bigint-negative-cmp',
      'error-hygiene',
      /\bprocess\.hrtime\.bigint\s*\(\s*\)\s*<\s*0n\b/u,
      '`process.hrtime.bigint() < 0n` is always `false` for monotonic nanosecond timestamps.',
    ),
    defPass52Rule(
      'no-performance-now-negative-cmp',
      'error-hygiene',
      /\bperformance\.now\s*\(\s*\)\s*<\s*0(?![.\d])/u,
      '`performance.now() < 0` is always `false` for monotonic millisecond timestamps.',
    ),
    defPass52Rule(
      'no-date-now-negative-cmp',
      'error-hygiene',
      /\bDate\.now\s*\(\s*\)\s*<\s*0(?![.\d])/u,
      '`Date.now() < 0` is always `false` on post-1970 wall clocks.',
    ),
    defPass52Rule(
      'no-os-uptime-memory-negative-cmp',
      'error-hygiene',
      /\bos\.(?:uptime|freemem|totalmem)\s*\(\s*\)\s*<\s*0(?![.\d])/u,
      '`os.uptime()` / `os.freemem()` / `os.totalmem()` are never negative.',
    ),
  ] as const

export const PASS52_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass52SourceInvariantRuleId, string>
> = Object.freeze({
  'no-buffer-from-empty-buffer-alloc':
    'Replaces redundant `Buffer.from(Buffer.alloc(0))` with `Buffer.alloc(0)`',
  'no-buffer-alloc-zero-search':
    'Eliminates guaranteed-miss searches on `Buffer.alloc(0)`',
  'no-buffer-alloc-zero-swap':
    'Eliminates no-op byte swaps on `Buffer.alloc(0)`',
  'no-buffer-alloc-zero-copy':
    'Eliminates zero-byte copies from `Buffer.alloc(0)`',
  'no-fs-negative-fd-ops':
    'Prevents guaranteed `EBADF` from negative file descriptors',
  'no-url-searchparams-empty-tostring':
    "Replaces constant `new URLSearchParams().toString()` with `''`",
  'no-url-searchparams-empty-lookup':
    'Eliminates guaranteed-miss lookups on empty `new URLSearchParams()`',
  'no-path-relative-empty-empty':
    "Replaces constant `path.relative('', '')` with `''`",
  'no-zlib-crc32-empty-buffer':
    'Replaces constant `crc32(Buffer.alloc(0))` with `0`',
  'no-crypto-oneshot-hash-empty-algo':
    "Prevents guaranteed errors from `crypto.hash('', data)`",
  'no-util-isdeepstrictequal-self-ident':
    'Catches tautological `isDeepStrictEqual(x, x)` self-checks',
  'no-util-types-check-primitive-lit':
    'Catches always-false `util.types.is*()` checks on primitive literals',
  'no-events-geteventlisteners-non-emitter':
    'Prevents `TypeError` from primitive targets in `getEventListeners()`',
  'no-events-once-empty-event-name':
    "Prevents dead `events.once(emitter, '')` listeners",
  'no-events-on-empty-event-name':
    "Prevents dead `events.on(emitter, '')` async iterators",
  'no-zlib-sync-empty-buffer-alloc':
    'Avoids synchronous zlib calls on constant `Buffer.alloc(0)`',
  'no-process-hrtime-bigint-negative-cmp':
    'Catches impossible `process.hrtime.bigint() < 0n` comparisons',
  'no-performance-now-negative-cmp':
    'Catches impossible `performance.now() < 0` comparisons',
  'no-date-now-negative-cmp': 'Catches impossible `Date.now() < 0` comparisons',
  'no-os-uptime-memory-negative-cmp':
    'Catches impossible negative comparisons on `os.uptime`/`freemem`/`totalmem`',
})
