# Self-describing scripts: `--describe` and `-h`/`--help`

Use [Optique and the shared terminal stack](terminal-interfaces.md) for new CLI
and TUI work while preserving the runner contract below.

Every vowen/repo CLI entry script answers two questions without being read or
run: `--describe` prints its one-line purpose and `-h`/`--help` prints its
usage. Both are intercepted by the shared entry runner BEFORE `main()` runs -
no lock taken, no side effect - so a help request is always safe, even against
a destructive script or while another holder has the repo lock.

## The runner

`.vowen/scripts/process/main/run.mts` exports the runner and the meta shape:

```ts
interface ScriptMeta {
  readonly describe: string
  readonly help: string
  readonly json?: 'result' | 'native'
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
```

- `describe` - one line, starts lowercase, no trailing period, what the
  script does. `--describe` prints it verbatim; script inventories and agents
  read it without opening the file.
- `help` - opens with a `Usage:` line naming the sanctioned invocation
  (`node scripts/...` or the `pnpm run` form where that is the documented
  entry), then one short line per flag `main()` actually parses. `--help`
  prints `describe`, a blank line, then `help`.
- `--describe` wins when both flags are present; a help request also beats
  the bare-`--` refusal.

## JSON execution

Every CLI entry supports both `--describe` and `--json`. Imported helpers do not expose CLI flags.

Every entry declares its JSON execution mode in `SCRIPT_META`:

- `json: 'result'` lets the runner emit one `{ok, exitCode, data?, error?}`
  object. Return a number, no value, or `{exitCode, data?, error?}`. A returned
  exit code overrides `process.exitCode`; a void return preserves it.
- `json: 'native'` preserves an existing script-owned JSON format. The runner
  does not append a status object. The script owns its normal JSON output.

`--json` without a declared mode fails before execution. `--describe --json`
remains available without execution. Exceptions and bare `--` refusals use
structured errors when JSON is requested. They retain a nonzero exit code.

Dependency-free entries use `runMainMinimal` with the same metadata and output contract. Bootstrap generators inline its canonical source so the flags work without the vowen payload or installed dependencies.

`entry-scripts-are-self-describing.mts` checks inspection support. `entry-scripts-support-json.mts` checks the runner and explicit JSON mode for the same CLI entry set.

Callbacks receive no arguments. The runner never changes `process.argv`,
intercepts stdout, or launches a replacement process.

Use `process/script-output.mts` in migrated result entries:

- `getScriptArgs()` removes `--json` before a script's own argument parser.
- `getScriptLogger()` returns the shared logger for human output. In JSON
  mode, it creates a logger bound to stderr for both output streams.
- `writeScriptStdout(...)` routes an explicit write to stderr in JSON mode.
  It preserves the write arguments and return value.
- `writeScriptStderr(...)` preserves diagnostic bytes, encoding, callbacks, and the write return value.
- `scriptStdio(stdio)` routes inherited child stdout to stderr in JSON mode.
  It preserves stdin, stderr, piped streams, signals, and the child process.

Use `abortScript(code)` for a nested failure that must stop execution. It preserves the nonzero exit code while allowing the runner to emit JSON. Do not call `process.exit()` before result emission.

These helpers do not capture output. Replace direct stdout writes explicitly
when converting an entry. Keep protocol handlers in native mode. Return
requested result data through `data` instead of printing a second JSON object.

## Rules

- The meta lives at the call site as a module-level `SCRIPT_META` const (or an
  existing exported usage const passed as `help`). Never duplicate usage text
  inside `main()` - the runner owns the interception, so in-main `-h`/`--help`
  handling is deleted, not kept as a fallback.
- Wrappers that forward argv to a child tool still self-describe; the vowen's
  own usage line is the answer, and it is the right place to document the
  wrapper's conventions.
- Protocol entries declare native JSON. Dependency-free entries use the minimal runner. Do not exempt an entry by filename.

## The new-script contract

Every NEW `.mts` script - onboarding steps, a skill's or hook's backing
script, a codified check - is born meeting all four of these, not retrofitted
later:

1. **Self-describes through the shared runner.** The entry is
   `runMain(main, SCRIPT_META)`; `--describe` and `-h`/`--help` answer before
   any side effect. The same entry declares and implements its JSON mode.
2. **Has a unit test.** Mirror-named under `test/repo/unit/`, exercising the
   exported pure functions; `entry-scripts-are-born-tested` enforces this for
   repo-owned entries (pre-contract scripts ride its script-owned
   `--update-baseline` ratchet).
3. **One path, one reference.** Every filesystem path is constructed exactly
   once in the package's own `paths.mts` and imported from there - never
   respelled inline (`path-hygiene`).
4. **The script IS the law.** A discipline lives in the runnable `.mts` (plus
   its check/hook registration), never only in prose or a skill's markdown
   (`code-is-law`); skills and commands stay thin wrappers over it.

## Agent output

Scripts should use the repository's agent-detection helper when selecting a
compact reporter. Do not assume a shared helper exists.
Agents determine success or failure from exit codes and errors, never from
success banners. Successful checks and hooks stay silent. Emit requested data
and actionable diagnostics. Compact coverage metrics remain useful output.
Keep routine phase starts, elapsed times, clean-file rows, and successful
child-step details out of normal output. Use the script's existing debug
channel when one exists. Document its namespace in `--help`.

Preserve warnings, failure diagnostics, exit codes, and artifact paths. Keep
help, JSON, hashes, generated content, and formatted stdin intact on stdout.
Do not mute the process-wide logger or discard successful subprocess output:
a successful command can still report warnings or required data. Classify
progress at its source. Human sessions can retain expanded final reports.

`.vowen/scripts/check/check-success-is-agent-silent.mts` checks authored check
scripts. It rejects `logger.success()` outside an explicit human-only branch.
Use `debugNs` for routine pass messages. The check preserves error and data
output. Shared hook protocol tests verify silent passes and unchanged block
exit codes and JSON.

Use the test runner's minimal reporter in agent sessions and retain GitHub
annotations in CI. `FUZZ_VERBOSE=1` restores fuzz progress and the default
reporter; lint and formatter runners accept `--verbose`. Document the
applicable override in `--help`.

The shared implementations are `.config/vitest.fuzz.vowen.config.mts`,
`.vowen/scripts/lint.mts`, `.vowen/scripts/lint/run.mts`, and
`.vowen/scripts/format.mts`. Unit configs retain Vitest's agent-aware reporter
default. Reduce routine output without disabling detectors or filtering
security findings. Runner output cannot control a hosting platform's notices.

## Enforcement

`.vowen/scripts/check/entry-scripts-are-self-describing.mts` scans every `.mts`
under `.vowen/scripts/` + `scripts/repo/` and flags:

1. **no-run-main** - an entry-guarded script that never calls the shared
   runner, so a help request runs the side effect.
2. **no-meta** - a `runMain(...)` call with no ScriptMeta second argument,
   leaving the runner nothing to print. TypeScript enforces the meta's shape
   once it is passed.
3. **runs-on-import** - a script that starts its own pipeline from a
   top-level statement (`main()`, `void main()`, `await main()`,
   `export const run = main().catch(…)`). Nothing gates on argv, so the work
   is already done by the time a help request could be read, and importing
   the module as a library runs it too. Defects 1 and 2 both need an entry
   guard to inspect, so a file with no guard at all used to read as "a
   library, out of scope" and pass: `node .vowen/scripts/update.mts
   --describe` ran a full taze update plus `pnpm install` and rewrote four
   tracked files. Keep the work inside `main`, export it for the tests, and
   end the file with the guard.

The check runs in the standard `pnpm run check` path wiring beside
`entry-scripts-are-fail-soft`.
