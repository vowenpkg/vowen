/**
 * @file Pass 12 (Loops 221–240) authored-source Code-is-Law invariants:
 *   Node 26 filesystem, Buffer, Path, Stream, Events, Child Process, OS,
 *   Process, Util, and Readline safety & modernization.
 */

import type {
  SourceInvariantCategory,
  SourceInvariantTarget,
} from './source-invariants-rules.mts'

export type Pass12SourceInvariantRuleId =
  | 'no-deprecated-fs-lstat-empty-cb'
  | 'no-deprecated-fs-open-octal-string'
  | 'no-deprecated-fs-unwatch-file'
  | 'no-fs-read-write-ascii-encoding'
  | 'no-buffer-from-empty-string'
  | 'no-buffer-alloc-zero-fill'
  | 'no-buffer-compare-self'
  | 'no-buffer-equals-self'
  | 'no-path-join-empty-only'
  | 'no-path-resolve-empty-only'
  | 'no-path-join-empty-string-only'
  | 'no-deprecated-stream-base-ctor'
  | 'no-negative-max-listeners'
  | 'no-spawn-windows-hide-false'
  | 'no-process-kill-magic-sigkill'
  | 'no-os-set-priority-mutate'
  | 'no-process-umask-string-arg'
  | 'no-process-exitcode-non-finite'
  | 'no-util-debuglog-empty-section'
  | 'no-readline-clearline-invalid-dir'

export interface Pass12SourceInvariantRule {
  readonly id: Pass12SourceInvariantRuleId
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

function defPass12Rule(
  id: Pass12SourceInvariantRuleId,
  category: SourceInvariantCategory,
  pattern: RegExp,
  message: string,
  target: SourceInvariantTarget = 'code',
  autoFixable = false,
): Pass12SourceInvariantRule {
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

export const PASS12_SOURCE_INVARIANT_RULES: readonly Pass12SourceInvariantRule[] =
  [
    defPass12Rule(
      'no-deprecated-fs-lstat-empty-cb',
      'error-hygiene',
      /\bfs\.lstat\s*\([^)\n]*,\s*\(\s*\)\s*=>/u,
      'Handle errors from `fs.lstat()` or use `lstatSync()` / `node:fs/promises`.',
    ),
    defPass12Rule(
      'no-deprecated-fs-open-octal-string',
      'modern-node',
      /\bfs\.open\s*\([^)\n]*['"]w\+['"]\s*,\s*['"]0/u,
      'Pass a numeric octal mode (`0o600`) to `fs.open()` instead of a quoted octal string.',
      'code-with-strings',
    ),
    defPass12Rule(
      'no-deprecated-fs-unwatch-file',
      'modern-node',
      /\b(?:fs\.)?unwatchFile\s*\(/u,
      'Avoid polling `fs.unwatchFile()`; manage watchers via `fs.watch()` + `.close()`.',
    ),
    defPass12Rule(
      'no-fs-read-write-ascii-encoding',
      'modern-node',
      /\b(?:read|write)FileSync\s*\([^,\n]+,\s*['"]ascii['"]\s*\)/u,
      "Avoid lossy `'ascii'` encoding in `readFileSync`/`writeFileSync`; use `'utf8'` or `'latin1'`.",
      'code-with-strings',
    ),
    defPass12Rule(
      'no-buffer-from-empty-string',
      'v8-perf',
      /\bBuffer\.from\s*\(\s*['"]['"]\s*\)/u,
      "Use `Buffer.alloc(0)` instead of `Buffer.from('')`.",
      'code-with-strings',
      true,
    ),
    defPass12Rule(
      'no-buffer-alloc-zero-fill',
      'v8-perf',
      /\bBuffer\.alloc\s*\(\s*0\s*,\s*[^)\n]+\)/u,
      'Remove unused fill argument on zero-length `Buffer.alloc(0, fill)`.',
    ),
    defPass12Rule(
      'no-buffer-compare-self',
      'type-safety',
      /\bBuffer\.compare\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*\)/u,
      '`Buffer.compare(buf, buf)` with identical buffers always returns `0`.',
    ),
    defPass12Rule(
      'no-buffer-equals-self',
      'type-safety',
      /([A-Za-z_$][\w$]*)\.equals\s*\(\s*\1\s*\)/u,
      '`buf.equals(buf)` comparing a buffer to itself is always `true`.',
    ),
    defPass12Rule(
      'no-path-join-empty-only',
      'modern-node',
      /\bpath\.(?:posix\.|win32\.)?join\s*\(\s*\)/u,
      "Use `'.'` directly instead of zero-argument `path.join()`.",
      'code',
      true,
    ),
    defPass12Rule(
      'no-path-resolve-empty-only',
      'modern-node',
      /\bpath\.(?:posix\.|win32\.)?resolve\s*\(\s*\)/u,
      'Use `process.cwd()` explicitly instead of zero-argument `path.resolve()`.',
      'code',
      true,
    ),
    defPass12Rule(
      'no-path-join-empty-string-only',
      'modern-node',
      /\bpath\.(?:posix\.|win32\.)?join\s*\(\s*['"]['"]\s*\)/u,
      "Use `'.'` directly instead of `path.join('')`.",
      'code-with-strings',
      true,
    ),
    defPass12Rule(
      'no-deprecated-stream-base-ctor',
      'modern-node',
      /\bnew\s+stream\.Stream\s*\(/u,
      'Avoid legacy `new stream.Stream()`; use `Readable`, `Writable`, `Duplex`, or `Transform`.',
    ),
    defPass12Rule(
      'no-negative-max-listeners',
      'error-hygiene',
      /\.setMaxListeners\s*\(\s*-\d+\s*\)/u,
      '`.setMaxListeners()` with a negative number throws `RangeError`; pass `0` for unlimited.',
    ),
    defPass12Rule(
      'no-spawn-windows-hide-false',
      'tooling',
      /\bwindowsHide\s*:\s*false\b/u,
      'Avoid `windowsHide: false` which flashes console windows on Windows.',
    ),
    defPass12Rule(
      'no-process-kill-magic-sigkill',
      'modern-node',
      /\.kill\s*\(\s*9\s*\)/u,
      "Pass named `'SIGKILL'` (or `'SIGTERM'`) instead of magic signal number `9`.",
      'code',
      true,
    ),
    defPass12Rule(
      'no-os-set-priority-mutate',
      'immutability',
      /\bos\.setPriority\s*\(/u,
      'Avoid mutating OS process scheduling priority via `os.setPriority()`.',
    ),
    defPass12Rule(
      'no-process-umask-string-arg',
      'modern-node',
      /\bprocess\.umask\s*\(\s*['"][^'"]+['"]\s*\)/u,
      'Pass a numeric octal mask (`0o077`) to `process.umask()` instead of a string.',
      'code-with-strings',
    ),
    defPass12Rule(
      'no-process-exitcode-non-finite',
      'error-hygiene',
      /\bprocess\.exitCode\s*=\s*(?:NaN|Infinity|-Infinity)\b/u,
      'Assign a finite integer exit code (`0` or `1`) to `process.exitCode`.',
    ),
    defPass12Rule(
      'no-util-debuglog-empty-section',
      'tooling',
      /\butil\.debuglog\s*\(\s*['"]['"]\s*\)/u,
      'Pass a non-empty namespace section string to `util.debuglog()`.',
      'code-with-strings',
    ),
    defPass12Rule(
      'no-readline-clearline-invalid-dir',
      'error-hygiene',
      /\breadline\.clearLine\s*\([^,\n]+,\s*(?:2|-2)\s*\)/u,
      '`readline.clearLine()` direction must be `-1`, `0`, or `1`.',
    ),
  ] as const

export const PASS12_SOURCE_INVARIANT_WINS: Readonly<
  Record<Pass12SourceInvariantRuleId, string>
> = Object.freeze({
  'no-deprecated-fs-lstat-empty-cb':
    'Prevents silently dropped errors in `fs.lstat()` callbacks',
  'no-deprecated-fs-open-octal-string':
    'Enforces numeric octal modes in `fs.open()` calls',
  'no-deprecated-fs-unwatch-file':
    'Eliminates legacy polling `fs.unwatchFile()` cleanup calls',
  'no-fs-read-write-ascii-encoding':
    "Prevents high-bit truncation from `'ascii'` file encoding",
  'no-buffer-from-empty-string':
    "Replaces `Buffer.from('')` with zero-overhead `Buffer.alloc(0)`",
  'no-buffer-alloc-zero-fill':
    'Removes unused fill arguments on zero-length `Buffer.alloc(0, fill)`',
  'no-buffer-compare-self':
    'Catches tautological `Buffer.compare(buf, buf)` self-comparisons',
  'no-buffer-equals-self':
    'Catches tautological `buf.equals(buf)` self-comparisons',
  'no-path-join-empty-only':
    "Replaces zero-argument `path.join()` with literal `'.'`",
  'no-path-resolve-empty-only':
    'Clarifies zero-argument `path.resolve()` as explicit `process.cwd()`',
  'no-path-join-empty-string-only':
    "Replaces `path.join('')` with literal `'.'`",
  'no-deprecated-stream-base-ctor':
    'Blocks legacy `new stream.Stream()` in favor of typed stream subclasses',
  'no-negative-max-listeners':
    'Prevents `RangeError` crashes from negative `.setMaxListeners()` counts',
  'no-spawn-windows-hide-false':
    'Prevents flashing console popups on Windows child-process spawns',
  'no-process-kill-magic-sigkill':
    "Replaces magic signal number `.kill(9)` with named `'SIGKILL'`",
  'no-os-set-priority-mutate':
    'Prevents process-wide OS scheduler priority mutations',
  'no-process-umask-string-arg':
    'Enforces numeric octal masks in `process.umask()` calls',
  'no-process-exitcode-non-finite':
    'Prevents invalid `NaN`/`Infinity` assignments to `process.exitCode`',
  'no-util-debuglog-empty-section':
    'Ensures `util.debuglog()` always declares a named debug section',
  'no-readline-clearline-invalid-dir':
    'Prevents invalid direction arguments to `readline.clearLine()`',
})
