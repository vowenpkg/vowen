/**
 * @file Pass 22 (Loops 421–440) authored-source Code-is-Law invariants:
 *   Node 26 Fetch/Headers/Response/URL, Web Streams, EventTarget, Messaging,
 *   Diagnostics Channel, FS safety, and Child-Process bounds.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass22SourceInvariantRuleId =
  | 'no-headers-empty-name'
  | 'no-new-response-invalid-status'
  | 'no-fetch-get-with-body'
  | 'no-url-protocol-missing-colon'
  | 'no-blob-empty-array-only'
  | 'no-compression-stream-invalid-format'
  | 'no-readable-stream-empty-source'
  | 'no-writable-stream-empty-sink'
  | 'no-event-target-empty-type'
  | 'no-new-custom-event-empty-type'
  | 'no-broadcast-channel-empty-name'
  | 'no-message-channel-unused-ctor'
  | 'no-diagnostics-channel-empty-name'
  | 'no-fs-symlink-invalid-type'
  | 'no-fs-copyfile-self-ident'
  | 'no-fs-rename-self-ident'
  | 'no-fs-rm-root-slash-literal'
  | 'no-fs-truncate-negative-len'
  | 'no-child-process-negative-timeout'
  | 'no-child-process-zero-maxbuffer'

export interface Pass22SourceInvariantRule {
  readonly id: Pass22SourceInvariantRuleId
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

function defPass22Rule(
  id: Pass22SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass22SourceInvariantRule {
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

export const PASS22_SOURCE_INVARIANT_RULES: readonly Pass22SourceInvariantRule[] =
  [
    defPass22Rule(
      'no-headers-empty-name',
      'error-hygiene',
      /\.headers\.(?:get|set|has|delete|append)\s*\(\s*['"]['"]\s*[,)]/u,
      "Empty header name `''` in `Headers` methods throws `TypeError` at runtime.",
      'code-with-strings',
    ),
    defPass22Rule(
      'no-new-response-invalid-status',
      'error-hygiene',
      /\bnew\s+Response\s*\([^,\n]+,\s*\{\s*status\s*:\s*(?:0|99|600|999)\b/u,
      '`new Response()` status must be in the valid HTTP range `200..599` (throws `RangeError`).',
    ),
    defPass22Rule(
      'no-fetch-get-with-body',
      'error-hygiene',
      /\bfetch\s*\([^,\n]+,\s*\{[^}\n]*\bmethod\s*:\s*['"](?:GET|HEAD)['"][^}\n]*\bbody\s*:/u,
      '`fetch()` with `GET` or `HEAD` method cannot include a request `body` (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass22Rule(
      'no-url-protocol-missing-colon',
      'error-hygiene',
      /\.protocol\s*[!=]==\s*['"](?:http|https|file|ws|wss)['"]/u,
      "WHATWG `URL.protocol` includes a trailing colon (`'https:'`, `'http:'`, `'file:'`).",
      'code-with-strings',
      true,
    ),
    defPass22Rule(
      'no-blob-empty-array-only',
      'v8-perf',
      /\bnew\s+Blob\s*\(\s*\[\s*\]\s*\)/u,
      'Use `new Blob()` instead of allocating a throwaway `[]` in `new Blob([])`.',
      'code',
      true,
    ),
    defPass22Rule(
      'no-compression-stream-invalid-format',
      'error-hygiene',
      /\bnew\s+(?:Compression|Decompression)Stream\s*\(\s*['"](?!gzip|deflate|deflate-raw|brotli)[a-zA-Z0-9_-]+['"]\s*\)/u,
      'Unsupported `CompressionStream`/`DecompressionStream` format (use `gzip`, `deflate`, `deflate-raw`, or `brotli`).',
      'code-with-strings',
    ),
    defPass22Rule(
      'no-readable-stream-empty-source',
      'v8-perf',
      /\bnew\s+ReadableStream\s*\(\s*\{\s*\}\s*\)/u,
      'Remove empty `{}` underlyingSource in `new ReadableStream({})`.',
    ),
    defPass22Rule(
      'no-writable-stream-empty-sink',
      'v8-perf',
      /\bnew\s+WritableStream\s*\(\s*\{\s*\}\s*\)/u,
      'Remove empty `{}` underlyingSink in `new WritableStream({})`.',
    ),
    defPass22Rule(
      'no-event-target-empty-type',
      'error-hygiene',
      /\.(?:addEventListener|removeEventListener)\s*\(\s*['"]['"]\s*,/u,
      'Pass a non-empty event type name to `addEventListener`/`removeEventListener`.',
      'code-with-strings',
    ),
    defPass22Rule(
      'no-new-custom-event-empty-type',
      'error-hygiene',
      /\bnew\s+(?:Custom)?Event\s*\(\s*['"]['"]\s*[,)]/u,
      'Pass a non-empty event type name to `new Event()` / `new CustomEvent()`.',
      'code-with-strings',
    ),
    defPass22Rule(
      'no-broadcast-channel-empty-name',
      'error-hygiene',
      /\bnew\s+BroadcastChannel\s*\(\s*['"]['"]\s*\)/u,
      'Pass a descriptive non-empty channel name to `new BroadcastChannel()`.',
      'code-with-strings',
    ),
    defPass22Rule(
      'no-message-channel-unused-ctor',
      'v8-perf',
      /^[ \t]*new\s+MessageChannel\s*\(\s*\)\s*;?[ \t]*$/mu,
      'Unused `new MessageChannel()` leaks open message ports and keeps the event loop alive.',
    ),
    defPass22Rule(
      'no-diagnostics-channel-empty-name',
      'tooling',
      /\bdiagnostics_channel\.channel\s*\(\s*['"]['"]\s*\)|\bchannel\s*\(\s*['"]['"]\s*\)/u,
      'Pass a namespaced non-empty name to `diagnostics_channel.channel()`.',
      'code-with-strings',
    ),
    defPass22Rule(
      'no-fs-symlink-invalid-type',
      'error-hygiene',
      /\bsymlink(?:Sync)?\s*\([^,\n]+,[^,\n]+,\s*['"](?!dir|file|junction)[a-z]+['"]\s*\)/u,
      "`fs.symlink` type must be `'file'`, `'dir'`, or `'junction'`.",
      'code-with-strings',
    ),
    defPass22Rule(
      'no-fs-copyfile-self-ident',
      'error-hygiene',
      /\bcopyFile(?:Sync)?\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\b/u,
      '`copyFile(p, p)` copying a file onto itself truncates or corrupts the file.',
    ),
    defPass22Rule(
      'no-fs-rename-self-ident',
      'error-hygiene',
      /\brename(?:Sync)?\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\b/u,
      '`rename(p, p)` renaming a path onto itself is a no-op typo.',
    ),
    defPass22Rule(
      'no-fs-rm-root-slash-literal',
      'security',
      /\brm(?:Sync)?\s*\(\s*['"]\/['"]/u,
      "Never pass literal root `'/'` to `rm`/`rmSync`.",
      'code-with-strings',
    ),
    defPass22Rule(
      'no-fs-truncate-negative-len',
      'error-hygiene',
      /\btruncate(?:Sync)?\s*\([^,\n]+,\s*-\d+\s*\)/u,
      '`truncate`/`truncateSync` with a negative length silently clamps to `0` bytes.',
    ),
    defPass22Rule(
      'no-child-process-negative-timeout',
      'error-hygiene',
      /\b(?:spawn|execFile)(?:Sync)?\s*\([^)\n]*\btimeout\s*:\s*-\d+/u,
      'Negative `timeout` in `spawn`/`execFile` throws `RangeError`.',
    ),
    defPass22Rule(
      'no-child-process-zero-maxbuffer',
      'error-hygiene',
      /\b(?:spawn|execFile)(?:Sync)?\s*\([^)\n]*\bmaxBuffer\s*:\s*0\b/u,
      '`maxBuffer: 0` immediately fails on any child output byte.',
    ),
  ] as const

export const PASS22_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass22SourceInvariantRuleId, string>
> = Object.freeze({
  'no-headers-empty-name':
    "Prevents runtime `TypeError` from empty `''` Headers field names",
  'no-new-response-invalid-status':
    'Prevents `RangeError` from out-of-range HTTP status codes in `new Response()`',
  'no-fetch-get-with-body':
    'Prevents `TypeError` from attaching a request body to `GET`/`HEAD` `fetch()`',
  'no-url-protocol-missing-colon':
    "Fixes missing trailing colon bugs in `url.protocol === 'https:'` checks",
  'no-blob-empty-array-only':
    'Eliminates throwaway `[]` allocation in `new Blob([])`',
  'no-compression-stream-invalid-format':
    'Prevents `TypeError` from invalid `CompressionStream` algorithms',
  'no-readable-stream-empty-source':
    'Removes no-op `{}` argument in `new ReadableStream({})`',
  'no-writable-stream-empty-sink':
    'Removes no-op `{}` argument in `new WritableStream({})`',
  'no-event-target-empty-type':
    'Ensures `addEventListener`/`removeEventListener` use non-empty event names',
  'no-new-custom-event-empty-type':
    'Ensures `Event`/`CustomEvent` instances use non-empty type names',
  'no-broadcast-channel-empty-name':
    'Ensures `BroadcastChannel` instances declare explicit non-empty names',
  'no-message-channel-unused-ctor':
    'Prevents leaked open ports from discarded `new MessageChannel()` calls',
  'no-diagnostics-channel-empty-name':
    'Ensures `diagnostics_channel.channel()` uses namespaced non-empty names',
  'no-fs-symlink-invalid-type':
    "Enforces valid `'file'`/`'dir'`/`'junction'` types in `fs.symlink()`",
  'no-fs-copyfile-self-ident':
    'Prevents self-overwrite truncation from `copyFile(p, p)`',
  'no-fs-rename-self-ident': 'Catches no-op self-rename `rename(p, p)` typos',
  'no-fs-rm-root-slash-literal':
    "Blocks catastrophic `rm('/')` / `rmSync('/')` root deletion calls",
  'no-fs-truncate-negative-len':
    'Prevents silent 0-byte truncation from negative `truncate()` lengths',
  'no-child-process-negative-timeout':
    'Prevents `RangeError` from negative `spawn`/`execFile` timeouts',
  'no-child-process-zero-maxbuffer':
    'Prevents immediate `ENOBUFS` failures from `maxBuffer: 0`',
})
