/**
 * @file Pass 27 (Loops 521–540) authored-source Code-is-Law invariants:
 *   Node 26 Request/Response/Headers/FormData/TransformStream/URLSearchParams,
 *   AbortController/TextEncoder/Blob/EventEmitter/Buffer, and FS/Path guards.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass27SourceInvariantRuleId =
  | 'no-new-request-empty-url'
  | 'no-new-response-null-body-status'
  | 'no-new-headers-empty-object'
  | 'no-formdata-empty-key'
  | 'no-transform-stream-empty-arg'
  | 'no-url-searchparams-empty-object'
  | 'no-url-searchparams-empty-string'
  | 'no-abort-controller-abort-undefined'
  | 'no-text-encoder-encodeinto-empty'
  | 'no-blob-array-single-empty-string'
  | 'no-event-emitter-on-empty-event'
  | 'no-buffer-concat-negative-total-len'
  | 'no-fs-writefile-null-data'
  | 'no-fs-appendfile-empty-string'
  | 'no-fs-mkdtemp-empty-prefix'
  | 'no-fs-readdir-empty-path'
  | 'no-fs-stat-empty-path'
  | 'no-path-isabsolute-empty-string'
  | 'no-path-format-empty-object'
  | 'no-path-parse-empty-string'

export interface Pass27SourceInvariantRule {
  readonly id: Pass27SourceInvariantRuleId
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

function defPass27Rule(
  id: Pass27SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass27SourceInvariantRule {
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

export const PASS27_SOURCE_INVARIANT_RULES: readonly Pass27SourceInvariantRule[] =
  [
    defPass27Rule(
      'no-new-request-empty-url',
      'error-hygiene',
      /\bnew\s+Request\s*\(\s*['"]['"]\s*[,)]/u,
      "`new Request('')` throws `TypeError` in Node without a valid URL.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-new-response-null-body-status',
      'error-hygiene',
      /\bnew\s+Response\s*\(\s*['"][^'"\n]+['"]\s*,\s*\{\s*status\s*:\s*(?:204|205|304)\b/u,
      '`new Response()` with null-body status `204`/`205`/`304` cannot include a body (throws `TypeError`).',
      'code-with-strings',
    ),
    defPass27Rule(
      'no-new-headers-empty-object',
      'v8-perf',
      /\bnew\s+Headers\s*\(\s*\{\s*\}\s*\)/u,
      'Use `new Headers()` instead of allocating a throwaway `{}` in `new Headers({})`.',
      'code',
      true,
    ),
    defPass27Rule(
      'no-formdata-empty-key',
      'error-hygiene',
      /\bformData\.(?:append|set|get|has|delete)\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a non-empty field name to `FormData` methods instead of `''`.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-transform-stream-empty-arg',
      'v8-perf',
      /\bnew\s+TransformStream\s*\(\s*\{\s*\}\s*\)/u,
      'Use `new TransformStream()` instead of passing an empty `{}` transformer.',
      'code',
      true,
    ),
    defPass27Rule(
      'no-url-searchparams-empty-object',
      'v8-perf',
      /\bnew\s+URLSearchParams\s*\(\s*\{\s*\}\s*\)/u,
      'Use `new URLSearchParams()` instead of allocating `{}` in `new URLSearchParams({})`.',
      'code',
      true,
    ),
    defPass27Rule(
      'no-url-searchparams-empty-string',
      'v8-perf',
      /\bnew\s+URLSearchParams\s*\(\s*['"]['"]\s*\)/u,
      "Use `new URLSearchParams()` instead of passing an empty string `''`.",
      'code-with-strings',
      true,
    ),
    defPass27Rule(
      'no-abort-controller-abort-undefined',
      'modern-node',
      /\.abort\s*\(\s*undefined\s*\)/u,
      'Call `.abort()` directly instead of passing redundant `undefined`.',
      'code',
      true,
    ),
    defPass27Rule(
      'no-text-encoder-encodeinto-empty',
      'v8-perf',
      /\.encodeInto\s*\(\s*['"]['"]\s*,/u,
      "Calling `encodeInto('', buf)` always writes 0 bytes and is a no-op.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-blob-array-single-empty-string',
      'v8-perf',
      /\bnew\s+Blob\s*\(\s*\[\s*['"]['"]\s*\]\s*\)/u,
      "Use `new Blob()` instead of `new Blob([''])`.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-event-emitter-on-empty-event',
      'error-hygiene',
      /\.(?:on|once|off|emit|addListener|removeListener)\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a non-empty event name to `EventEmitter` methods instead of `''`.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-buffer-concat-negative-total-len',
      'error-hygiene',
      /\bBuffer\.concat\s*\([^,\n]+,\s*-\d+\s*\)/u,
      'Negative `totalLength` in `Buffer.concat()` throws `ERR_OUT_OF_RANGE`.',
    ),
    defPass27Rule(
      'no-fs-writefile-null-data',
      'error-hygiene',
      /\bwriteFile(?:Sync)?\s*\([^,\n]+,\s*(?:null|undefined)\s*[,)]/u,
      '`writeFile`/`writeFileSync` with `null`/`undefined` data throws `ERR_INVALID_ARG_TYPE`.',
    ),
    defPass27Rule(
      'no-fs-appendfile-empty-string',
      'v8-perf',
      /\bappendFile(?:Sync)?\s*\([^,\n]+,\s*['"]['"]\s*[,)]/u,
      "Avoid appending constant empty string `''` via `appendFile`/`appendFileSync`.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-fs-mkdtemp-empty-prefix',
      'error-hygiene',
      /\bmkdtemp(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      'Pass an explicit directory prefix (for example `path.join(os.tmpdir(), "vowen-")`) to `mkdtemp`.',
      'code-with-strings',
    ),
    defPass27Rule(
      'no-fs-readdir-empty-path',
      'error-hygiene',
      /\breaddir(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`readdir('')` / `readdirSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-fs-stat-empty-path',
      'error-hygiene',
      /\b(?:stat|lstat|exists|unlink|rmdir)(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "Passing empty string `''` to `fs` path operations always fails or returns false.",
      'code-with-strings',
    ),
    defPass27Rule(
      'no-path-isabsolute-empty-string',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?isAbsolute\s*\(\s*['"]['"]\s*\)/u,
      "`path.isAbsolute('')` always returns `false`.",
      'code-with-strings',
      true,
    ),
    defPass27Rule(
      'no-path-format-empty-object',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?format\s*\(\s*\{\s*\}\s*\)/u,
      "`path.format({})` always returns `''`.",
      'code',
      true,
    ),
    defPass27Rule(
      'no-path-parse-empty-string',
      'v8-perf',
      /\bpath\.(?:posix\.|win32\.)?parse\s*\(\s*['"]['"]\s*\)/u,
      "Avoid calling `path.parse('')` on a constant empty path literal.",
      'code-with-strings',
    ),
  ] as const

export const PASS27_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass27SourceInvariantRuleId, string>
> = Object.freeze({
  'no-new-request-empty-url':
    "Prevents runtime `TypeError` from `new Request('')`",
  'no-new-response-null-body-status':
    'Prevents `TypeError` from attaching a body to `204`/`205`/`304` Responses',
  'no-new-headers-empty-object':
    'Eliminates throwaway `{}` allocation in `new Headers({})`',
  'no-formdata-empty-key':
    'Ensures `FormData` operations use non-empty field names',
  'no-transform-stream-empty-arg':
    'Eliminates throwaway `{}` allocation in `new TransformStream({})`',
  'no-url-searchparams-empty-object':
    'Eliminates throwaway `{}` allocation in `new URLSearchParams({})`',
  'no-url-searchparams-empty-string':
    "Simplifies `new URLSearchParams('')` to `new URLSearchParams()`",
  'no-abort-controller-abort-undefined':
    'Removes redundant `undefined` argument in `.abort(undefined)`',
  'no-text-encoder-encodeinto-empty':
    "Removes no-op `encodeInto('', buf)` calls",
  'no-blob-array-single-empty-string':
    "Simplifies `new Blob([''])` to `new Blob()`",
  'no-event-emitter-on-empty-event':
    'Prevents accidental empty-string event names in `EventEmitter` calls',
  'no-buffer-concat-negative-total-len':
    'Prevents `ERR_OUT_OF_RANGE` from negative `Buffer.concat` totalLength',
  'no-fs-writefile-null-data':
    'Prevents `ERR_INVALID_ARG_TYPE` from `writeFile(p, null/undefined)`',
  'no-fs-appendfile-empty-string':
    "Eliminates no-op `appendFile(p, '')` syscalls",
  'no-fs-mkdtemp-empty-prefix':
    'Ensures `mkdtemp` uses an explicit temp directory prefix',
  'no-fs-readdir-empty-path': "Prevents guaranteed `ENOENT` from `readdir('')`",
  'no-fs-stat-empty-path':
    'Prevents guaranteed `ENOENT` from empty-path `fs` calls',
  'no-path-isabsolute-empty-string':
    "Replaces constant `path.isAbsolute('')` with `false`",
  'no-path-format-empty-object':
    "Replaces constant `path.format({})` with `''`",
  'no-path-parse-empty-string':
    "Eliminates trivial `path.parse('')` calls on empty literals",
})
