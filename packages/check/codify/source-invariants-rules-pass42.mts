/**
 * @file Pass 42 (Loops 821–840) authored-source Code-is-Law invariants:
 *   Node 26 `URL.parse('')`, illegal `new AbortSignal()`, crypto zero-keylen &
 *   empty-algo guards, Buffer/Zlib/FS/Child-Process/DNS/Performance empty-input
 *   guards, uncloneable `structuredClone`, and empty base64/URI codings.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass42SourceInvariantRuleId =
  | 'no-url-parse-static-empty'
  | 'no-new-abort-signal-ctor'
  | 'no-crypto-scrypt-zero-keylen'
  | 'no-crypto-create-hash-empty-algo'
  | 'no-crypto-hkdf-zero-keylen'
  | 'no-buffer-isbuffer-literal'
  | 'no-zlib-crc32-empty-string'
  | 'no-fs-glob-empty-pattern'
  | 'no-fs-opendir-empty-path'
  | 'no-fs-statfs-empty-path'
  | 'no-fs-create-stream-empty-path'
  | 'no-child-process-spawn-empty-cmd'
  | 'no-child-process-execfile-empty-cmd'
  | 'no-child-process-exec-empty-cmd'
  | 'no-child-process-fork-empty-path'
  | 'no-dns-resolve-empty-host'
  | 'no-performance-clear-empty-name'
  | 'no-structured-clone-function-or-symbol'
  | 'no-atob-btoa-empty-string'
  | 'no-encode-decode-uri-empty-string'

export interface Pass42SourceInvariantRule {
  readonly id: Pass42SourceInvariantRuleId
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

function defPass42Rule(
  id: Pass42SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass42SourceInvariantRule {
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

export const PASS42_SOURCE_INVARIANT_RULES: readonly Pass42SourceInvariantRule[] =
  [
    defPass42Rule(
      'no-url-parse-static-empty',
      'v8-perf',
      /\bURL\.parse\s*\(\s*['"]['"]\s*\)/u,
      "`URL.parse('')` always returns `null`.",
      'code-with-strings',
      true,
    ),
    defPass42Rule(
      'no-new-abort-signal-ctor',
      'error-hygiene',
      /\bnew\s+AbortSignal\s*\(/u,
      '`new AbortSignal()` throws `TypeError: Illegal constructor`; use `new AbortController()` or `AbortSignal.abort()`.',
    ),
    defPass42Rule(
      'no-crypto-scrypt-zero-keylen',
      'security',
      /\bscrypt(?:Sync)?\s*\([^,\n]+,[^,\n]+,\s*0\s*[,)]/u,
      '`scrypt` with `keylen = 0` derives an empty key; derive at least 32 bytes.',
    ),
    defPass42Rule(
      'no-crypto-create-hash-empty-algo',
      'error-hygiene',
      /\bcreate(?:Hash|Hmac)\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a concrete digest algorithm such as `'sha256'` to `createHash`/`createHmac`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-crypto-hkdf-zero-keylen',
      'security',
      /\bhkdf(?:Sync)?\s*\([^,\n]+,[^,\n]+,[^,\n]+,[^,\n]+,\s*0\s*[,)]/u,
      '`hkdf` with `keylen = 0` derives an empty key; derive at least 32 bytes.',
      'code-with-strings',
    ),
    defPass42Rule(
      'no-buffer-isbuffer-literal',
      'v8-perf',
      /\bBuffer\.isBuffer\s*\(\s*(?:null|undefined|\d+|true|false|['"][^'"\n]*['"])\s*\)/u,
      '`Buffer.isBuffer()` on a primitive literal always returns `false`.',
      'code-with-strings',
    ),
    defPass42Rule(
      'no-zlib-crc32-empty-string',
      'v8-perf',
      /\bcrc32\s*\(\s*['"]['"]\s*\)/u,
      "`zlib.crc32('')` always returns `0`.",
      'code-with-strings',
      true,
    ),
    defPass42Rule(
      'no-fs-glob-empty-pattern',
      'error-hygiene',
      /\bglob(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a non-empty glob pattern to `fs.glob`/`globSync` instead of `''`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-fs-opendir-empty-path',
      'error-hygiene',
      /\bopendir(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`opendir('')` / `opendirSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-fs-statfs-empty-path',
      'error-hygiene',
      /\bstatfs(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`statfs('')` / `statfsSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-fs-create-stream-empty-path',
      'error-hygiene',
      /\bcreate(?:Read|Write)Stream\s*\(\s*['"]['"]\s*[,)]/u,
      "`createReadStream('')` / `createWriteStream('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-child-process-spawn-empty-cmd',
      'error-hygiene',
      /\bspawn(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`spawn('')` / `spawnSync('')` throws `ERR_INVALID_ARG_VALUE`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-child-process-execfile-empty-cmd',
      'error-hygiene',
      /\bexecFile(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`execFile('')` / `execFileSync('')` throws `ERR_INVALID_ARG_VALUE`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-child-process-exec-empty-cmd',
      'error-hygiene',
      /\bexec(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a real command to `exec`/`execSync` instead of `''`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-child-process-fork-empty-path',
      'error-hygiene',
      /\bfork\s*\(\s*['"]['"]\s*[,)]/u,
      "`child_process.fork('')` always fails with `ERR_INVALID_ARG_VALUE`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-dns-resolve-empty-host',
      'error-hygiene',
      /\bdns\.resolve(?:4|6|Cname|Mx|Txt|Srv)?\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a non-empty hostname to `dns.resolve*()` instead of `''`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-performance-clear-empty-name',
      'tooling',
      /\bperformance\.clear(?:Marks|Measures)\s*\(\s*['"]['"]\s*\)/u,
      "Call `performance.clearMarks()` with no args or a non-empty mark name instead of `''`.",
      'code-with-strings',
    ),
    defPass42Rule(
      'no-structured-clone-function-or-symbol',
      'error-hygiene',
      /\bstructuredClone\s*\(\s*(?:Symbol\s*\(|\(\s*\)\s*=>)/u,
      'Functions and Symbols cannot be cloned by `structuredClone()` (throws `DataCloneError`).',
    ),
    defPass42Rule(
      'no-atob-btoa-empty-string',
      'v8-perf',
      /\b(?:atob|btoa)\s*\(\s*['"]['"]\s*\)/u,
      "`atob('')` and `btoa('')` always return `''`.",
      'code-with-strings',
      true,
    ),
    defPass42Rule(
      'no-encode-decode-uri-empty-string',
      'v8-perf',
      /\b(?:encode|decode)URI(?:Component)?\s*\(\s*['"]['"]\s*\)/u,
      "`encodeURI('')` / `encodeURIComponent('')` / `decodeURI*('')` always return `''`.",
      'code-with-strings',
      true,
    ),
  ] as const

export const PASS42_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass42SourceInvariantRuleId, string>
> = Object.freeze({
  'no-url-parse-static-empty': "Replaces constant `URL.parse('')` with `null`",
  'no-new-abort-signal-ctor':
    'Prevents `TypeError: Illegal constructor` from `new AbortSignal()`',
  'no-crypto-scrypt-zero-keylen':
    'Prevents zero-length derived keys from `scrypt`',
  'no-crypto-create-hash-empty-algo':
    "Prevents runtime errors from `createHash('')` / `createHmac('')`",
  'no-crypto-hkdf-zero-keylen': 'Prevents zero-length derived keys from `hkdf`',
  'no-buffer-isbuffer-literal':
    'Eliminates constant-false `Buffer.isBuffer(<literal>)` checks',
  'no-zlib-crc32-empty-string': "Replaces constant `crc32('')` with `0`",
  'no-fs-glob-empty-pattern':
    "Prevents invalid empty patterns in `fs.glob('')`",
  'no-fs-opendir-empty-path': "Prevents guaranteed `ENOENT` from `opendir('')`",
  'no-fs-statfs-empty-path': "Prevents guaranteed `ENOENT` from `statfs('')`",
  'no-fs-create-stream-empty-path':
    "Prevents guaranteed `ENOENT` from `createReadStream('')` / `createWriteStream('')`",
  'no-child-process-spawn-empty-cmd':
    "Prevents `ERR_INVALID_ARG_VALUE` from `spawn('')`",
  'no-child-process-execfile-empty-cmd':
    "Prevents `ERR_INVALID_ARG_VALUE` from `execFile('')`",
  'no-child-process-exec-empty-cmd':
    "Prevents invalid empty commands in `exec('')`",
  'no-child-process-fork-empty-path':
    "Prevents `ERR_INVALID_ARG_VALUE` from `fork('')`",
  'no-dns-resolve-empty-host':
    "Prevents invalid empty hostnames in `dns.resolve*('')`",
  'no-performance-clear-empty-name':
    "Avoids ambiguous empty `''` names in `performance.clearMarks/Measures`",
  'no-structured-clone-function-or-symbol':
    'Prevents guaranteed `DataCloneError` from cloning functions or symbols',
  'no-atob-btoa-empty-string':
    "Replaces constant `atob('')` / `btoa('')` with `''`",
  'no-encode-decode-uri-empty-string':
    "Replaces constant `encodeURI*('')` / `decodeURI*('')` with `''`",
})
