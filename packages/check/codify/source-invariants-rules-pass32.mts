/**
 * @file Pass 32 (Loops 621–640) authored-source Code-is-Law invariants:
 *   Node 26 URL/URLPattern/Response/File/MessageEvent, Buffer empty guards,
 *   empty-path FS operations, DNS/Net empty inputs, and `import.meta.resolve`.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass32SourceInvariantRuleId =
  | 'no-url-canparse-empty-string'
  | 'no-url-pattern-empty-string'
  | 'no-response-redirect-empty-url'
  | 'no-response-json-undefined-arg'
  | 'no-new-file-empty-name'
  | 'no-new-message-event-empty-type'
  | 'no-buffer-from-empty-array'
  | 'no-buffer-bytelength-empty-string'
  | 'no-buffer-isencoding-empty-string'
  | 'no-fs-access-empty-path'
  | 'no-fs-realpath-empty-path'
  | 'no-fs-readlink-empty-path'
  | 'no-fs-mkdir-empty-path'
  | 'no-fs-rm-empty-path'
  | 'no-fs-chmod-empty-path'
  | 'no-fs-readfile-empty-path'
  | 'no-fs-writefile-empty-path'
  | 'no-dns-lookup-empty-host'
  | 'no-net-isip-empty-string'
  | 'no-import-meta-resolve-empty'

export interface Pass32SourceInvariantRule {
  readonly id: Pass32SourceInvariantRuleId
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

function defPass32Rule(
  id: Pass32SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass32SourceInvariantRule {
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

export const PASS32_SOURCE_INVARIANT_RULES: readonly Pass32SourceInvariantRule[] =
  [
    defPass32Rule(
      'no-url-canparse-empty-string',
      'v8-perf',
      /\bURL\.canParse\s*\(\s*['"]['"]\s*\)/u,
      "`URL.canParse('')` always returns `false`.",
      'code-with-strings',
      true,
    ),
    defPass32Rule(
      'no-url-pattern-empty-string',
      'error-hygiene',
      /\bnew\s+URLPattern\s*\(\s*['"]['"]\s*\)/u,
      "`new URLPattern('')` throws `TypeError` without a valid pattern or base URL.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-response-redirect-empty-url',
      'error-hygiene',
      /\bResponse\.redirect\s*\(\s*['"]['"]\s*[,)]/u,
      "`Response.redirect('')` throws `TypeError` on an empty URL.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-response-json-undefined-arg',
      'error-hygiene',
      /\bResponse\.json\s*\(\s*undefined\s*[,)]/u,
      '`Response.json(undefined)` throws `TypeError` (`undefined` is not valid JSON).',
    ),
    defPass32Rule(
      'no-new-file-empty-name',
      'error-hygiene',
      /\bnew\s+File\s*\([^,\n]+,\s*['"]['"]\s*[,)]/u,
      "Pass a non-empty filename to `new File(parts, name)` instead of `''`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-new-message-event-empty-type',
      'error-hygiene',
      /\bnew\s+MessageEvent\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a non-empty event type to `new MessageEvent()` instead of `''`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-buffer-from-empty-array',
      'v8-perf',
      /\bBuffer\.from\s*\(\s*\[\s*\]\s*\)/u,
      'Use `Buffer.alloc(0)` instead of allocating a throwaway `[]` in `Buffer.from([])`.',
      'code',
      true,
    ),
    defPass32Rule(
      'no-buffer-bytelength-empty-string',
      'v8-perf',
      /\bBuffer\.byteLength\s*\(\s*['"]['"]\s*(?:,[^)\n]*)?\)/u,
      "`Buffer.byteLength('')` always returns `0`.",
      'code-with-strings',
      true,
    ),
    defPass32Rule(
      'no-buffer-isencoding-empty-string',
      'v8-perf',
      /\bBuffer\.isEncoding\s*\(\s*['"]['"]\s*\)/u,
      "`Buffer.isEncoding('')` always returns `false`.",
      'code-with-strings',
      true,
    ),
    defPass32Rule(
      'no-fs-access-empty-path',
      'error-hygiene',
      /\baccess(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`access('')` / `accessSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-fs-realpath-empty-path',
      'error-hygiene',
      /\brealpath(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`realpath('')` / `realpathSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-fs-readlink-empty-path',
      'error-hygiene',
      /\breadlink(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`readlink('')` / `readlinkSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-fs-mkdir-empty-path',
      'error-hygiene',
      /\bmkdir(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`mkdir('')` / `mkdirSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-fs-rm-empty-path',
      'error-hygiene',
      /\brm(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`rm('')` / `rmSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-fs-chmod-empty-path',
      'error-hygiene',
      /\bchmod(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`chmod('')` / `chmodSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-fs-readfile-empty-path',
      'error-hygiene',
      /\breadFile(?:Sync)?\s*\(\s*['"]['"]\s*[,)]/u,
      "`readFile('')` / `readFileSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-fs-writefile-empty-path',
      'error-hygiene',
      /\bwriteFile(?:Sync)?\s*\(\s*['"]['"]\s*,/u,
      "`writeFile('')` / `writeFileSync('')` always fails with `ENOENT`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-dns-lookup-empty-host',
      'error-hygiene',
      /\bdns\.lookup\s*\(\s*['"]['"]\s*[,)]/u,
      "Pass a valid hostname to `dns.lookup()` instead of `''`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-net-isip-empty-string',
      'v8-perf',
      /\bnet\.isIP(?:v4|v6)?\s*\(\s*['"]['"]\s*\)/u,
      "`net.isIP('')` always returns `0` / `false`.",
      'code-with-strings',
    ),
    defPass32Rule(
      'no-import-meta-resolve-empty',
      'esm',
      /\bimport\.meta\.resolve\s*\(\s*['"]['"]\s*\)/u,
      "`import.meta.resolve('')` always throws `ERR_MODULE_NOT_FOUND`.",
      'code-with-strings',
    ),
  ] as const

export const PASS32_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass32SourceInvariantRuleId, string>
> = Object.freeze({
  'no-url-canparse-empty-string':
    "Replaces constant `URL.canParse('')` with `false`",
  'no-url-pattern-empty-string':
    "Prevents runtime `TypeError` from `new URLPattern('')`",
  'no-response-redirect-empty-url':
    "Prevents runtime `TypeError` from `Response.redirect('')`",
  'no-response-json-undefined-arg':
    'Prevents runtime `TypeError` from `Response.json(undefined)`',
  'no-new-file-empty-name':
    'Ensures `new File()` instances declare a non-empty filename',
  'no-new-message-event-empty-type':
    'Ensures `new MessageEvent()` instances declare a non-empty type',
  'no-buffer-from-empty-array':
    'Eliminates throwaway `[]` allocation in `Buffer.from([])`',
  'no-buffer-bytelength-empty-string':
    "Replaces constant `Buffer.byteLength('')` with `0`",
  'no-buffer-isencoding-empty-string':
    "Replaces constant `Buffer.isEncoding('')` with `false`",
  'no-fs-access-empty-path': "Prevents guaranteed `ENOENT` from `access('')`",
  'no-fs-realpath-empty-path':
    "Prevents guaranteed `ENOENT` from `realpath('')`",
  'no-fs-readlink-empty-path':
    "Prevents guaranteed `ENOENT` from `readlink('')`",
  'no-fs-mkdir-empty-path': "Prevents guaranteed `ENOENT` from `mkdir('')`",
  'no-fs-rm-empty-path': "Prevents guaranteed `ENOENT` from `rm('')`",
  'no-fs-chmod-empty-path': "Prevents guaranteed `ENOENT` from `chmod('')`",
  'no-fs-readfile-empty-path':
    "Prevents guaranteed `ENOENT` from `readFile('')`",
  'no-fs-writefile-empty-path':
    "Prevents guaranteed `ENOENT` from `writeFile('')`",
  'no-dns-lookup-empty-host':
    "Prevents invalid empty-hostname calls to `dns.lookup('')`",
  'no-net-isip-empty-string':
    "Eliminates trivial `net.isIP('')` calls on empty literals",
  'no-import-meta-resolve-empty':
    "Prevents guaranteed resolution errors from `import.meta.resolve('')`",
})
