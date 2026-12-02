# Windows gotchas: the portability classes, each with its canonical fix

Every entry below shipped a real windows-only CI failure in this repo; several
were invisible for the code's whole life because they fail OPEN (a guard
allows, a gate skips) rather than loud. When touching spawn/path/URL code,
check this list first. Use a Vowen-local helper when one exists, and avoid
hand-rolled platform tests.

Enforced by `.vowen/scripts/check/source-is-win32-portable.mts` (in `check --all`).

## 1. `.cmd` shims need a shell (`pnpm`, `npm`, `yarn`, npm-installed bins)

`spawnSync('pnpm', …)` works on unix and FAILS on windows: `pnpm` is
`pnpm.cmd` there, and an unshelled spawn cannot execute a `.cmd`. Any script
that invokes pnpm through spawn must use the platform shell option.

Fix: use the local `isWin32()` helper from
`.vowen/scripts/paths/runtime.mts` to set the shell option.
Native executables (`git`, `node`) do NOT need it.

## 2. Drive doubling: `new URL(…).pathname` yields `/D:/…`

On windows a file URL's `.pathname` keeps a leading slash before the drive
(`/D:/a/repo/x.mts`). Any later resolve doubles the drive
(`D:\D:\a\…` → MODULE_NOT_FOUND). Six test suites spawned their hook children
through this shape; whichever ran under CI contention crashed, reading as a
"rotating" flake.

Fix: `fileURLToPath(new URL(…))` from `node:url`. Never `.pathname` for a
filesystem path.

## 3. Shebangs do not execute

`#!/usr/bin/env node` is meaningless on windows. Spawning an npm package's
`bin/` script directly, as the RuleTester does with `oxlint`'s node-shim bin,
fails on every windows run.

Fix: run non-`.exe` bins through `process.execPath`:
`spawnSync(process.execPath, [binPath, …args])`. It is identical on unix and
the only working path on windows.

## 4. Separator-sensitive path matching

`startsWith('/')`, `.split('/')`, and path regexes silently mismatch
windows-form paths (`D:\…`). This is the standing
[`paths-are-normalized-before-match-at-edit`](paths-are-normalized-before-match-at-edit.md) rule: run
`normalizePath` from `.vowen/scripts/paths/normalize.mts` (or the local
`toUnixPath` helper before scripts are available) BEFORE any separator-sensitive operation, and prefer
`path.join`/`path.sep` for construction.

## 5. CRLF on process output

Raw child-process output carries `\r\n` on windows; an exact compare or a
`$`-anchored regex against an un-trimmed line fails. Trim raw output before
comparing it. Use the local process wrapper at
`.vowen/scripts/process/child-process.mts` in authored scripts.

## 6. Platform tests: `WIN32`, not `process.platform`

Hand-rolled platform checks scatter the decision and drift. Use
`isWin32()` from `.vowen/scripts/paths/runtime.mts` for Windows-specific
branches. Use `process.platform` for other platform checks unless a local
helper exists.

## The shape of the failure

Windows breakage in this codebase has never been loud: each class above
surfaced as an ALLOW that should have been a block, a skipped gate, an empty
result, or a "flake". When a windows-only failure makes no sense, assume one
of these six until the inputs prove otherwise, and narrate decision inputs
under `VOWEN_DEBUG` rather than guessing (the diagnostic ladder that found
these: stderr-carrying asserts → fail-open catch debug → decision-input
narration).

## 7. POSIX tokenizers eat backslash paths in command strings

`shell-quote`, the vowen's shell parser, applies POSIX escape semantics to
every command string, so `cd C:\Users\x` tokenizes to `C:Usersx`. The mangled
target then fails git resolution, vowen detection fails SAFE to vowen, and
convention guards false-block non-vowen work. The whole chain is windows-only,
and it stayed invisible until a stderr-carrying assert printed the block text.

Fix: recover drive-letter targets from the RAW command, gated on the
tokenizer having seen a real drive-ish token (a raw-only regex harvests prose
mentions, the substring-scanner class). See `lastCdTarget` in
`.claude/hooks/vowen/_shared/vowen-context.mts`.

## 8. Short spawn timeouts die to win32 process-creation latency

A `spawnSync`/`spawn` with a short `timeout:` (a few seconds) that is fine on
POSIX gets KILLED on windows under CI load: process creation there launches a
`.cmd`/`.bat` through cmd.exe (no cheap fork), and a loaded runner spikes past
the budget. The killed probe returns empty output, which a PreToolUse guard
reads as "tool absent" and FAILS OPEN. The gh-token-hygiene storage check
stopped enforcing on windows exactly this way (a chained-command test caught
it: `0 !== 2`, an allow where a block was due).

Fix: wrap a LOCAL process-spawn timeout in `spawnTimeoutMs(<ms>)` from
`.claude/hooks/vowen/_shared/spawn-timeout.mts` (win32 gets 6x headroom; POSIX keeps the base: a
missing binary still fails fast via ENOENT, so the ceiling only extends
patience for a present-but-slow process). A NETWORK spawn (`gh api`,
`gh pr list`) keeps its raw bounded timeout, since scaling a network budget by
platform is wrong, and opts out with a `// win-timeout: network` note inside
the call. Enforced by the `spawn-timeout` rule (hooks only: a script that times
out fails loud, not open).

## 9. Hardcoded POSIX dirs: use the vowen-lib path helpers

A literal `/tmp`, `~`, `/home/USER`, or `~/.config` has no meaning on windows
(temp is `%TEMP%`, home is `%USERPROFILE%`, config is `%APPDATA%`). Use
`os.tmpdir()` and `os.homedir()` from `node:os` for temporary and home
directories. Use the platform's documented configuration location when one is
required. Never build a path from a hardcoded POSIX absolute.

## Watch-list: classes not yet observed here

No scanner yet (nothing has shipped a failure in this repo), but they follow the
same portability rule:

- A case-insensitive filesystem makes `Foo.mts` and `foo.mts` collide; a
  case-sensitive path compare can double-count or miss a match.
- Reserved names (`CON`, `NUL`, `AUX`, `COM1`) and `:` in a filename are illegal
  on windows.
- `MAX_PATH` (260 chars) truncates deep paths without long-path support.
- Env-var names are case-insensitive (`PATH` === `Path`); don't key a map on
  exact-case env names.
