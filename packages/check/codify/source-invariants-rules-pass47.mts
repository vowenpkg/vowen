/**
 * @file Pass 47 (Loops 921–940) authored-source Code-is-Law invariants:
 *   Node 26 URL object URLs, TextDecoder/Buffer empty inputs, FS link/realpath/
 *   ftruncate guards, `process.kill`/`dlopen`, `util.format`/`inspect`, Crypto
 *   `randomUUID`/`getRandomValues`, and `path.normalize`/`toNamespacedPath`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass47SourceInvariantRuleId =
  | 'no-url-createobjecturl-non-blob'
  | 'no-url-revokeobjecturl-empty'
  | 'no-text-decoder-decode-empty-u8'
  | 'no-buffer-tojson-empty-alloc'
  | 'no-buffer-from-empty-u8'
  | 'no-buffer-from-empty-arraybuffer'
  | 'no-fs-lchmod-empty-path'
  | 'no-fs-lchown-empty-path'
  | 'no-fs-lutimes-empty-path'
  | 'no-fs-symlink-empty-target'
  | 'no-fs-realpath-native-empty'
  | 'no-fs-ftruncate-negative-len'
  | 'no-process-kill-nan-pid'
  | 'no-process-dlopen-empty-path'
  | 'no-util-format-empty-call'
  | 'no-util-inspect-empty-call'
  | 'no-crypto-randomuuid-invalid-arg'
  | 'no-crypto-getrandomvalues-empty-ta'
  | 'no-path-tonamespacedpath-empty'
  | 'no-path-normalize-empty-string'

export interface Pass47SourceInvariantRule {
  readonly id: Pass47SourceInvariantRuleId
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

function defPass47Rule(
  id: Pass47SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass47SourceInvariantRule {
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

export const PASS47_SOURCE_INVARIANT_RULES: readonly Pass47SourceInvariantRule[] =
  [
    defPass47Rule(
      'no-url-createobjecturl-non-blob',
      'error-hygiene',
      /\bURL\.createObjectURL\s*\(\s*(?:null|undefined|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`URL.createObjectURL()` requires a `Blob` or `MediaSource` (throws `TypeError` on literals).',
      'code-with-strings',
    ),
    defPass47Rule(
      'no-url-revokeobjecturl-empty',
      'v8-perf',
      /\bURL\.revokeObjectURL\s*\(\s*['"]['"]\s*\)/u,
      "`URL.revokeObjectURL('')` with an empty string is always a no-op.",
      'code-with-strings',
    ),
    defPass47Rule(
      'no-text-decoder-decode-empty-u8',
      'v8-perf',
      /\.decode\s*\(\s*new\s+Uint8Array\s*\(\s*0\s*\)\s*\)/u,
      'Avoid allocating `new Uint8Array(0)` just to pass to `TextDecoder.decode()`.',
    ),
    defPass47Rule(
      'no-buffer-tojson-empty-alloc',
      'v8-perf',
      /\bBuffer\.alloc\s*\(\s*0\s*\)\.toJSON\s*\(\s*\)/u,
      "`Buffer.alloc(0).toJSON()` always returns `{ type: 'Buffer', data: [] }`.",
    ),
    defPass47Rule(
      'no-buffer-from-empty-u8',
      'v8-perf',
      /\bBuffer\.from\s*\(\s*new\s+Uint8Array\s*\(\s*0\s*\)\s*\)/u,
      'Use `Buffer.alloc(0)` instead of `Buffer.from(new Uint8Array(0))`.',
      'code',
      true,
    ),
    defPass47Rule(
      'no-buffer-from-empty-arraybuffer',
      'v8-perf',
      /\bBuffer\.from\s*\(\s*new\s+ArrayBuffer\s*\(\s*0\s*\)\s*\)/u,
      'Use `Buffer.alloc(0)` instead of `Buffer.from(new ArrayBuffer(0))`.',
      'code',
      true,
    ),
    defPass47Rule(
      'no-fs-lchmod-empty-path',
      'error-hygiene',
      /\blchmod(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`lchmod('')` / `lchmodSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass47Rule(
      'no-fs-lchown-empty-path',
      'error-hygiene',
      /\blchown(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`lchown('')` / `lchownSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass47Rule(
      'no-fs-lutimes-empty-path',
      'error-hygiene',
      /\blutimes(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`lutimes('')` / `lutimesSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass47Rule(
      'no-fs-symlink-empty-target',
      'error-hygiene',
      /\bsymlink(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`symlink('')` / `symlinkSync('')` with an empty target path is invalid.",
      'code-with-strings',
    ),
    defPass47Rule(
      'no-fs-realpath-native-empty',
      'error-hygiene',
      /\brealpath(?:Sync)?\.native\s*\(\s*['"]['"]\s*[,)]/u,
      "`realpathSync.native('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass47Rule(
      'no-fs-ftruncate-negative-len',
      'error-hygiene',
      /\bftruncate(?:Sync)?\s*\([^,\n]+,\s*-\d+\s*\)/u,
      '`ftruncate`/`ftruncateSync` with a negative length silently clamps to `0` bytes.',
    ),
    defPass47Rule(
      'no-process-kill-nan-pid',
      'error-hygiene',
      /\bprocess\.kill\s*\(\s*NaN\b/u,
      '`process.kill(NaN)` throws or targets PID `0` (entire process group).',
    ),
    defPass47Rule(
      'no-process-dlopen-empty-path',
      'error-hygiene',
      /\bprocess\.dlopen\s*\([^,\n]+,\s*['"]['"]\s*[,)]/u,
      "`process.dlopen(module, '')` always fails to load an addon.",
      'code-with-strings',
    ),
    defPass47Rule(
      'no-util-format-empty-call',
      'v8-perf',
      /\butil\.format\s*\(\s*\)/u,
      "`util.format()` with no arguments always returns `''`.",
      'code',
      true,
    ),
    defPass47Rule(
      'no-util-inspect-empty-call',
      'v8-perf',
      /\butil\.inspect\s*\(\s*\)/u,
      "`util.inspect()` with no arguments always returns `'undefined'`.",
    ),
    defPass47Rule(
      'no-crypto-randomuuid-invalid-arg',
      'error-hygiene',
      /\brandomUUID\s*\(\s*(?:null|\d+|['"][^'"\n]*['"])\s*\)/u,
      '`randomUUID()` only accepts an optional options object (throws `ERR_INVALID_ARG_TYPE` on literals).',
      'code-with-strings',
    ),
    defPass47Rule(
      'no-crypto-getrandomvalues-empty-ta',
      'v8-perf',
      /\bgetRandomValues\s*\(\s*new\s+(?:Uint8|Uint16|Uint32|Int8|Int16|Int32)Array\s*\(\s*0\s*\)\s*\)/u,
      'Filling a zero-length TypedArray via `getRandomValues()` generates zero entropy.',
    ),
    defPass47Rule(
      'no-path-tonamespacedpath-empty',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?toNamespacedPath\s*\(\s*['"]['"]\s*\)/u,
      "`path.toNamespacedPath('')` always returns `''`.",
      'code-with-strings',
      true,
    ),
    defPass47Rule(
      'no-path-normalize-empty-string',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?normalize\s*\(\s*['"]['"]\s*\)/u,
      "`path.normalize('')` always returns `'.'`.",
      'code-with-strings',
      true,
    ),
  ] as const

export const PASS47_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass47SourceInvariantRuleId, string>
> = Object.freeze({
  'no-url-createobjecturl-non-blob':
    'Prevents `TypeError` from non-Blob literals in `URL.createObjectURL()`',
  'no-url-revokeobjecturl-empty':
    "Removes no-op `URL.revokeObjectURL('')` calls",
  'no-text-decoder-decode-empty-u8':
    'Eliminates throwaway `new Uint8Array(0)` in `TextDecoder.decode()`',
  'no-buffer-tojson-empty-alloc':
    'Eliminates constant `Buffer.alloc(0).toJSON()` allocations',
  'no-buffer-from-empty-u8':
    'Replaces `Buffer.from(new Uint8Array(0))` with `Buffer.alloc(0)`',
  'no-buffer-from-empty-arraybuffer':
    'Replaces `Buffer.from(new ArrayBuffer(0))` with `Buffer.alloc(0)`',
  'no-fs-lchmod-empty-path': "Prevents guaranteed `ENOENT` from `lchmod('')`",
  'no-fs-lchown-empty-path': "Prevents guaranteed `ENOENT` from `lchown('')`",
  'no-fs-lutimes-empty-path': "Prevents guaranteed `ENOENT` from `lutimes('')`",
  'no-fs-symlink-empty-target':
    "Prevents invalid empty symlink target in `symlink('')`",
  'no-fs-realpath-native-empty':
    "Prevents guaranteed `ENOENT` from `realpathSync.native('')`",
  'no-fs-ftruncate-negative-len':
    'Prevents silent 0-byte truncation from negative `ftruncate()` lengths',
  'no-process-kill-nan-pid':
    'Prevents accidental process-group signals from `process.kill(NaN)`',
  'no-process-dlopen-empty-path':
    "Prevents guaranteed addon load failures from `process.dlopen(mod, '')`",
  'no-util-format-empty-call': "Replaces constant `util.format()` with `''`",
  'no-util-inspect-empty-call':
    "Eliminates constant `'undefined'` `util.inspect()` calls",
  'no-crypto-randomuuid-invalid-arg':
    'Prevents `ERR_INVALID_ARG_TYPE` from invalid `randomUUID()` arguments',
  'no-crypto-getrandomvalues-empty-ta':
    'Prevents zero-entropy `getRandomValues(new TypedArray(0))` calls',
  'no-path-tonamespacedpath-empty':
    "Replaces constant `path.toNamespacedPath('')` with `''`",
  'no-path-normalize-empty-string':
    "Replaces constant `path.normalize('')` with `'.'`",
})
