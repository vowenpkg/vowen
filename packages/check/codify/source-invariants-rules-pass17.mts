/**
 * @file Pass 17 (Loops 321–340) authored-source Code-is-Law invariants:
 *   Node 26 Web APIs (URL, TextDecoder/Encoder, AbortSignal, structuredClone,
 *   Performance, Intl), timers, workers, fs octal arguments, and Buffer/Path
 *   boundary guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass17SourceInvariantRuleId =
  | 'no-url-searchparams-leading-qmark-literal'
  | 'no-new-url-empty-string'
  | 'no-text-decoder-empty-label'
  | 'no-text-encoder-encode-empty'
  | 'no-abort-signal-timeout-negative'
  | 'no-abort-signal-any-empty'
  | 'no-structured-clone-primitive-literal'
  | 'no-performance-mark-empty-name'
  | 'no-timers-delay-negative'
  | 'no-settimeout-nan-delay'
  | 'no-worker-empty-filename'
  | 'no-intl-empty-locale'
  | 'no-fs-chmod-string-octal-arg'
  | 'no-fs-mkdir-string-octal-arg'
  | 'no-fs-utimes-nan-time'
  | 'no-buffer-alloc-negative-size'
  | 'no-buffer-subarray-same-bounds'
  | 'no-path-relative-same-ident'
  | 'no-path-empty-literal-inspect'
  | 'no-legacy-process-hrtime'

export interface Pass17SourceInvariantRule {
  readonly id: Pass17SourceInvariantRuleId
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

function defPass17Rule(
  id: Pass17SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass17SourceInvariantRule {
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

export const PASS17_SOURCE_INVARIANT_RULES: readonly Pass17SourceInvariantRule[] =
  [
    defPass17Rule(
      'no-url-searchparams-leading-qmark-literal',
      'modern-node',
      /\bnew\s+URLSearchParams\s*\(\s*['"]\?/u,
      "Omit the leading `'?'` in `new URLSearchParams('a=1')` literals.",
      'code-with-strings',
      true,
    ),
    defPass17Rule(
      'no-new-url-empty-string',
      'error-hygiene',
      /\bnew\s+URL\s*\(\s*['"]['"]\s*(?:,|\))/u,
      "`new URL('')` throws `TypeError: Invalid URL` at runtime.",
      'code-with-strings',
    ),
    defPass17Rule(
      'no-text-decoder-empty-label',
      'error-hygiene',
      /\bnew\s+TextDecoder\s*\(\s*['"]['"]\s*\)/u,
      "`new TextDecoder('')` throws `RangeError` for an unknown encoding; omit or pass `'utf-8'`.",
      'code-with-strings',
    ),
    defPass17Rule(
      'no-text-encoder-encode-empty',
      'v8-perf',
      /\.encode\s*\(\s*['"]['"]\s*\)/u,
      "Use `new Uint8Array(0)` instead of `encoder.encode('')`.",
      'code-with-strings',
    ),
    defPass17Rule(
      'no-abort-signal-timeout-negative',
      'error-hygiene',
      /\bAbortSignal\.timeout\s*\(\s*-\d+\s*\)/u,
      '`AbortSignal.timeout()` with a negative millisecond value throws `TypeError`.',
    ),
    defPass17Rule(
      'no-abort-signal-any-empty',
      'v8-perf',
      /\bAbortSignal\.any\s*\(\s*\[\s*\]\s*\)/u,
      '`AbortSignal.any([])` returns a never-aborting dummy signal.',
    ),
    defPass17Rule(
      'no-structured-clone-primitive-literal',
      'v8-perf',
      /\bstructuredClone\s*\(\s*(?:['"][^'"\n]*['"]|\d+|true|false|null|undefined)\s*\)/u,
      'Primitives are immutable; remove redundant `structuredClone()` on primitive literals.',
      'code-with-strings',
      true,
    ),
    defPass17Rule(
      'no-performance-mark-empty-name',
      'tooling',
      /\bperformance\.(?:mark|measure)\s*\(\s*['"]['"]\s*[,)]/u,
      'Pass a descriptive non-empty name to `performance.mark()`/`performance.measure()`.',
      'code-with-strings',
    ),
    defPass17Rule(
      'no-timers-delay-negative',
      'error-hygiene',
      /\bdelay\s*\(\s*-\d+\s*\)/u,
      'Avoid negative delay durations in `delay(-n)`.',
    ),
    defPass17Rule(
      'no-settimeout-nan-delay',
      'error-hygiene',
      /\bset(?:Timeout|Interval)\s*\([^,\n]+,\s*(?:NaN|Infinity)\s*\)/u,
      '`setTimeout`/`setInterval` with `NaN` or `Infinity` silently coerces to `1ms` delay.',
    ),
    defPass17Rule(
      'no-worker-empty-filename',
      'error-hygiene',
      /\bnew\s+Worker\s*\(\s*['"]['"]\s*\)/u,
      "`new Worker('')` fails at runtime; pass a valid module URL or path.",
      'code-with-strings',
    ),
    defPass17Rule(
      'no-intl-empty-locale',
      'error-hygiene',
      /\bnew\s+Intl\.(?:DateTimeFormat|NumberFormat|Collator|PluralRules|Segmenter)\s*\(\s*['"]['"]\s*[,)]/u,
      "Passing empty locale `''` to `Intl.*` throws `RangeError`; pass `undefined` or a BCP 47 tag.",
      'code-with-strings',
    ),
    defPass17Rule(
      'no-fs-chmod-string-octal-arg',
      'modern-node',
      /\bchmod(?:Sync)?\s*\([^,\n]+,\s*['"]0?[0-7]{3,4}['"]\s*\)/u,
      'Pass a numeric octal literal (`0o600`, `0o755`) to `chmod`/`chmodSync` instead of a quoted string.',
      'code-with-strings',
      true,
    ),
    defPass17Rule(
      'no-fs-mkdir-string-octal-arg',
      'modern-node',
      /\bmkdir(?:Sync)?\s*\([^,\n]+,\s*['"]0?[0-7]{3,4}['"]\s*\)/u,
      'Pass a numeric octal literal (`0o700`, `0o755`) to `mkdir`/`mkdirSync` instead of a quoted string.',
      'code-with-strings',
      true,
    ),
    defPass17Rule(
      'no-fs-utimes-nan-time',
      'error-hygiene',
      /\butimes(?:Sync)?\s*\([^)\n]*\bNaN\b/u,
      'Passing `NaN` to `utimes`/`utimesSync` throws `RangeError` or writes invalid timestamps.',
    ),
    defPass17Rule(
      'no-buffer-alloc-negative-size',
      'error-hygiene',
      /\bBuffer\.alloc\s*\(\s*-\d+/u,
      '`Buffer.alloc()` with a negative byte size throws `RangeError` at runtime.',
    ),
    defPass17Rule(
      'no-buffer-subarray-same-bounds',
      'v8-perf',
      /\.subarray\s*\(\s*(\d+)\s*,\s*\1\s*\)/u,
      '`.subarray(n, n)` with identical bounds always returns an empty zero-length view.',
    ),
    defPass17Rule(
      'no-path-relative-same-ident',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?relative\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/u,
      "`path.relative(p, p)` with identical paths always returns `''`.",
    ),
    defPass17Rule(
      'no-path-empty-literal-inspect',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?(?:basename|dirname|extname)\s*\(\s*['"]['"]\s*\)/u,
      'Avoid calling `path.basename`/`dirname`/`extname` on an empty string literal.',
      'code-with-strings',
    ),
    defPass17Rule(
      'no-legacy-process-hrtime',
      'modern-node',
      /\bprocess\.hrtime\s*\(\s*\)/u,
      'Prefer `process.hrtime.bigint()` or `performance.now()` over legacy tuple `process.hrtime()`.',
    ),
  ] as const

export const PASS17_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass17SourceInvariantRuleId, string>
> = Object.freeze({
  'no-url-searchparams-leading-qmark-literal':
    "Cleans redundant leading `'?'` in `new URLSearchParams()` literals",
  'no-new-url-empty-string': "Prevents runtime `TypeError` from `new URL('')`",
  'no-text-decoder-empty-label':
    "Prevents runtime `RangeError` from `new TextDecoder('')`",
  'no-text-encoder-encode-empty':
    "Replaces `encoder.encode('')` call overhead with `new Uint8Array(0)`",
  'no-abort-signal-timeout-negative':
    'Prevents `TypeError` from negative `AbortSignal.timeout(-n)` values',
  'no-abort-signal-any-empty':
    'Eliminates dummy `AbortSignal.any([])` allocations',
  'no-structured-clone-primitive-literal':
    'Eliminates redundant `structuredClone()` calls on immutable primitive literals',
  'no-performance-mark-empty-name':
    'Ensures `performance.mark`/`measure` calls use descriptive non-empty names',
  'no-timers-delay-negative':
    'Prevents invalid negative durations in `delay(-n)` calls',
  'no-settimeout-nan-delay':
    'Prevents silent 1ms coercion from `NaN`/`Infinity` timer delays',
  'no-worker-empty-filename': "Prevents runtime failure from `new Worker('')`",
  'no-intl-empty-locale':
    "Prevents runtime `RangeError` from empty `''` locales in `Intl.*`",
  'no-fs-chmod-string-octal-arg':
    'Enforces numeric octal literals in `chmod`/`chmodSync` calls',
  'no-fs-mkdir-string-octal-arg':
    'Enforces numeric octal literals in `mkdir`/`mkdirSync` calls',
  'no-fs-utimes-nan-time':
    'Prevents invalid `NaN` timestamps in `utimes`/`utimesSync`',
  'no-buffer-alloc-negative-size':
    'Prevents runtime `RangeError` from negative `Buffer.alloc(-n)` sizes',
  'no-buffer-subarray-same-bounds':
    'Catches always-empty `.subarray(n, n)` views with identical bounds',
  'no-path-relative-same-ident':
    'Catches tautological `path.relative(p, p)` calls',
  'no-path-empty-literal-inspect':
    'Removes no-op `path.basename`/`dirname`/`extname` calls on empty literals',
  'no-legacy-process-hrtime':
    'Migrates legacy tuple `process.hrtime()` to `process.hrtime.bigint()` / `performance.now()`',
})
