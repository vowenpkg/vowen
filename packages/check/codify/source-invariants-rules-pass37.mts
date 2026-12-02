/**
 * @file Pass 37 (Loops 721–740) authored-source Code-is-Law invariants:
 *   Node 26 SQLite, Zlib, FS empty-path guards, `process.emitWarning`,
 *   `util.styleText`/`stripVTControlCharacters`, Crypto key creation, Buffer,
 *   Intl, Atomics, and `new Headers([])`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass37SourceInvariantRuleId =
  | 'no-sqlite-empty-path'
  | 'no-zlib-compress-empty-string'
  | 'no-fs-open-empty-path'
  | 'no-fs-cp-empty-path'
  | 'no-fs-link-empty-path'
  | 'no-fs-chown-empty-path'
  | 'no-fs-utimes-empty-path'
  | 'no-fs-watch-empty-path'
  | 'no-fs-copyfile-empty-path'
  | 'no-fs-rename-empty-path'
  | 'no-fs-truncate-empty-path'
  | 'no-process-emit-warning-empty'
  | 'no-util-styletext-empty-format'
  | 'no-util-stripvt-empty-string'
  | 'no-crypto-create-key-empty-string'
  | 'no-crypto-secret-key-empty-buf'
  | 'no-buffer-from-empty-encoded-string'
  | 'no-intl-supported-locales-empty'
  | 'no-atomics-wait-negative-timeout'
  | 'no-new-headers-empty-array'

export interface Pass37SourceInvariantRule {
  readonly id: Pass37SourceInvariantRuleId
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

function defPass37Rule(
  id: Pass37SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass37SourceInvariantRule {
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

export const PASS37_SOURCE_INVARIANT_RULES: readonly Pass37SourceInvariantRule[] =
  [
    defPass37Rule(
      'no-sqlite-empty-path',
      'error-hygiene',
      /\bnew\s+DatabaseSync\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass an explicit file path or `':memory:'` to `new DatabaseSync()` instead of `''`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-zlib-compress-empty-string',
      'v8-perf',
      /\b(?:gzip|gunzip|deflate|inflate|brotliCompress|brotliDecompress)Sync\s*\(\s*['"]['"]\s*[,)]/u,
      "Avoid compressing or decompressing constant empty string `''` via `zlib`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-open-empty-path',
      'error-hygiene',
      /\bopenSync\s*\(\s*['"]['"]\s*,/u,
      "`openSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-cp-empty-path',
      'error-hygiene',
      /\bcp(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`cp('')` / `cpSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-link-empty-path',
      'error-hygiene',
      /\blink(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`link('')` / `linkSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-chown-empty-path',
      'error-hygiene',
      /\bchown(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`chown('')` / `chownSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-utimes-empty-path',
      'error-hygiene',
      /\butimes(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`utimes('')` / `utimesSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-watch-empty-path',
      'error-hygiene',
      /\bwatch\s*\(\s*['"]['"]\s*[,)]/u,
      "`watch('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-copyfile-empty-path',
      'error-hygiene',
      /\bcopyFile(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`copyFile('')` / `copyFileSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-rename-empty-path',
      'error-hygiene',
      /\brename(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`rename('')` / `renameSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-fs-truncate-empty-path',
      'error-hygiene',
      /\btruncate(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`truncate('')` / `truncateSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-process-emit-warning-empty',
      'tooling',
      /\bprocess\.emitWarning\s*\(\s*['"]['"]\s*[,)]/u,
      'Pass a descriptive warning message to `process.emitWarning()`.',
      'code-with-strings',
    ),
    defPass37Rule(
      'no-util-styletext-empty-format',
      'error-hygiene',
      /\bstyleText\s*\(\s*['"]['"]\s*,/u,
      "`util.styleText('', text)` throws `ERR_INVALID_ARG_VALUE` for an empty format name.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-util-stripvt-empty-string',
      'v8-perf',
      /\bstripVTControlCharacters\s*\(\s*['"]['"]\s*\)/u,
      "`stripVTControlCharacters('')` always returns `''`.",
      'code-with-strings',
      true,
    ),
    defPass37Rule(
      'no-crypto-create-key-empty-string',
      'error-hygiene',
      /\bcreate(?:Private|Public)Key\s*\(\s*['"]['"]\s*\)/u,
      "`createPrivateKey('')` / `createPublicKey('')` always throws an unsupported key error.",
      'code-with-strings',
    ),
    defPass37Rule(
      'no-crypto-secret-key-empty-buf',
      'security',
      /\bcreateSecretKey\s*\(\s*Buffer\.alloc\s*\(\s*0\s*\)\s*\)/u,
      'Do not construct a zero-length secret key with `createSecretKey(Buffer.alloc(0))`.',
    ),
    defPass37Rule(
      'no-buffer-from-empty-encoded-string',
      'v8-perf',
      /\bBuffer\.from\s*\(\s*['"]['"]\s*,\s*['"][a-z0-9-]+['"]\s*\)/u,
      "Use `Buffer.alloc(0)` instead of `Buffer.from('', encoding)`.",
      'code-with-strings',
      true,
    ),
    defPass37Rule(
      'no-intl-supported-locales-empty',
      'v8-perf',
      /\bIntl\.[A-Za-z]+\.supportedLocalesOf\s*\(\s*\[\s*\]\s*\)/u,
      '`Intl.*.supportedLocalesOf([])` always returns `[]`.',
      'code',
      true,
    ),
    defPass37Rule(
      'no-atomics-wait-negative-timeout',
      'error-hygiene',
      /\bAtomics\.wait(?:Async)?\s*\([^,\n]+,[^,\n]+,[^,\n]+,\s*-\d+\s*\)/u,
      'Negative timeout in `Atomics.wait`/`waitAsync` clamps to `0` and times out immediately.',
    ),
    defPass37Rule(
      'no-new-headers-empty-array',
      'v8-perf',
      /\bnew\s+Headers\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new Headers()` instead of allocating a throwaway `[]` in `new Headers([])`.',
      'code',
      true,
    ),
  ] as const

export const PASS37_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass37SourceInvariantRuleId, string>
> = Object.freeze({
  'no-sqlite-empty-path':
    "Requires explicit file path or `':memory:'` in `new DatabaseSync()`",
  'no-zlib-compress-empty-string':
    "Eliminates trivial `zlib` compression/decompression on empty `''` literals",
  'no-fs-open-empty-path': "Prevents guaranteed `ENOENT` from `openSync('')`",
  'no-fs-cp-empty-path': "Prevents guaranteed `ENOENT` from `cp('')`",
  'no-fs-link-empty-path': "Prevents guaranteed `ENOENT` from `link('')`",
  'no-fs-chown-empty-path': "Prevents guaranteed `ENOENT` from `chown('')`",
  'no-fs-utimes-empty-path': "Prevents guaranteed `ENOENT` from `utimes('')`",
  'no-fs-watch-empty-path': "Prevents guaranteed `ENOENT` from `watch('')`",
  'no-fs-copyfile-empty-path':
    "Prevents guaranteed `ENOENT` from `copyFile('')`",
  'no-fs-rename-empty-path': "Prevents guaranteed `ENOENT` from `rename('')`",
  'no-fs-truncate-empty-path':
    "Prevents guaranteed `ENOENT` from `truncate('')`",
  'no-process-emit-warning-empty':
    'Ensures `process.emitWarning()` always emits descriptive text',
  'no-util-styletext-empty-format':
    "Prevents `ERR_INVALID_ARG_VALUE` from `util.styleText('', text)`",
  'no-util-stripvt-empty-string':
    "Replaces constant `stripVTControlCharacters('')` with `''`",
  'no-crypto-create-key-empty-string':
    "Prevents guaranteed key parse failures from `createPublicKey('')`",
  'no-crypto-secret-key-empty-buf':
    'Blocks zero-byte symmetric keys in `createSecretKey(Buffer.alloc(0))`',
  'no-buffer-from-empty-encoded-string':
    "Replaces `Buffer.from('', encoding)` with `Buffer.alloc(0)`",
  'no-intl-supported-locales-empty':
    'Replaces constant `Intl.*.supportedLocalesOf([])` with `[]`',
  'no-atomics-wait-negative-timeout':
    'Prevents immediate timeout bugs from negative `Atomics.wait` timeouts',
  'no-new-headers-empty-array':
    'Eliminates throwaway `[]` allocation in `new Headers([])`',
})
