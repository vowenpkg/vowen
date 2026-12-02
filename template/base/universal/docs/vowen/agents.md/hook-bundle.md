# hook-bundle

Faster warm dispatch for import-safe vowen hooks via a CJS rolldown bundle plus a V8 compile-cache loader. Hook sources stay `.mts`.

## Layout

- `.vowen/scripts/gen/hook-dispatch.mts` is the maker. It scans `.claude/hooks/vowen/` for hooks that are both import-safe (entrypoint-guarded) and export a `run(payload)` entry, then writes `.claude/hooks/vowen/_shared/dispatch-table.generated.mts`. That file is a STATIC table of `path` to `thunk` (one static `import()` per hook) that rolldown can see and bundle. A dynamic `import(path.join(HOOKS_DIR, rel))` can't be statically bundled, so the static table is what makes the dispatcher bundle-able.
- `.vowen/scripts/build/hook-bundle.mts` plus `.config/rolldown/hook-bundle/default.config.mts` is the build. Rolldown bundles the dispatcher, the generated table, every referenced hook, `_shared/`, and the approved published Socket/full-scan SDK dependency into `.claude/hooks/vowen/_dist/vowen-pack.generated.cjs`. Keep that SDK as a direct devDependency; the bundle includes its used modules. The CJS runtime bundle is tree-shaken and minified, with source maps disabled. A narrow per-line `vowen/no-minified-bundler-output` exemption covers this output. Readable `.mts` sources remain in `template/`. Installed browser runtimes and the bridge extension use the same `treeshake: true`, `minify: true`, and `sourcemap: false` settings. No `.d.mts` files are emitted.
- `.claude/hooks/vowen/index.cjs` is the hand-written thin loader (plain CJS, NOT bundled). It calls `require('node:module').enableCompileCache()` then `require('./_dist/vowen-pack.generated.cjs')`, forwarding the event arg (`process.argv[2]`). No path argument: Node reads `NODE_COMPILE_CACHE`, which `.git-hooks/_shared/run-step.sh` sets to `<tmpdir>/vowen/compile-cache` (mirrored node-side by `COMPILE_CACHE_DIR` in `.vowen/scripts/paths.mts`).
- `.claude/hooks/vowen/_shared/dispatch-hook.mts` is the dispatcher. It reads the event arg and stdin once, runs the trigger pre-flight, looks up the matching hooks in the static table, and runs each hook's exported `run(payload)` with early-exit on the first blocking decision.

## Why CJS, not type-stripped `.mts`

V8's compile cache (`module.enableCompileCache`) reliably caches and auto-flushes plain CJS modules on normal process exit. A type-stripped `.mts` dispatcher did NOT auto-flush. A normal exit left ZERO cache files on disk, so every spawn recompiled from scratch. Emitting a plain CJS bundle is the core rationale. The loader stays CJS, the bundle is CJS, and the compile cache actually persists between spawns.

## Edit pipeline (order is load-bearing)

1. Edit the hook source in `template/` (never the synced copy).
2. Rebuild the dispatch table + bundle (`.vowen/scripts/gen/hook-dispatch.mts`, then
   `build/hook-bundle.mts`) so the built artifact matches the sources.
3. Run the unit tests against the rebuilt state.
4. Dogfood the BUNDLE into the vowen's own live `.claude/` and verify
   the dispatcher behavior end-to-end (a synthetic payload through
   `index.cjs`).
5. If the payload ships via a GitHub release, cut that first; THEN sync
   commits to vowen members for the files a release does not carry.

Building before dogfooding is what keeps a stale `vowen-pack.generated.cjs` from being
distributed: the sync ships whatever bundle exists, so a bundle built from
pre-edit sources propagates silently and the sources-vs-bundle drift only
surfaces when a member's dispatcher misbehaves.

## What the bundle does and does NOT speed up

Most of a cold hook spawn (~1s) is Node STARTUP (process create plus runtime init), with an idle baseline near 100ms. That is fixed cost the bundle and cache cannot touch. The compile cache only removes module-COMPILE time on warm spawns. The real process-count win comes from collapsing many per-hook `node` spawns into one dispatcher spawn per event. The bundle plus cache is the secondary compile-time win on top. Do not overclaim a blanket "Nx faster hook" number.

## Session startup budget

Session startup checks the installed dispatcher and required dependencies without importing each hook source or running package installation.
`broken-hook-detector` reports missing runtime files and directs repair to setup.
`check:hooks` owns exhaustive import and routing validation through `hook-bundle-build-is-clean` and `dispatch-artifacts-are-rebuilt`.

Service readiness uses one 300 ms deadline for both CLI adapters.
A missing launch file produces an immediate diagnostic without spawning a process or waiting for readiness.
A running service with unavailable authentication remains distinct from a service that is starting.
Readiness requires a healthy response; a timeout must close its request and must not report success.

## Bundled-set scope (gated extension point)

Only hooks that are entrypoint-guarded (`import.meta.url` matches `process.argv[1]`) and export a `run(payload)`/`check(payload)` are eligible. Importing them must not fire `main()` and must not call `process.exit()`, which would tear down the shared dispatcher for every hook. The maker skips the rest. `settings.json` routes each hook event (`PreToolUse`, `PostToolUse`, `Stop`, `SessionStart`) to one `index.cjs <Event>` invocation, and the dispatcher runs every bundle-safe hook for that event from the static table. Non-bundle-safe hooks keep their own standalone `settings.json` entries. A `PreToolUse`/`PostToolUse` block surfaces via exit code 2; a `Stop` block uses the stdout-JSON decision protocol (`DispatchResult.decision`).

For `PreToolUse`/`PostToolUse` the event's coarse `settings.json` matcher is a regex prefilter - Claude Code only spawns the dispatcher when the tool matches it, then the dispatcher does an exact per-hook `tools` match. A tool a bundled hook declares but the coarse matcher omits never reaches the dispatcher, so `dispatch-matchers-cover-hook-tools` asserts every bundled hook's `tools` is covered by its event's matcher.

## Single-hook addressing (`vowen-dispatch-single-hook-v1`)

`index.cjs <Event> <hook-name>` narrows the dispatch to the ONE table entry with that name. The vowen's user-global dispatcher, canonical copy `scripts/repo/user-global/vowen-dispatch.mts`, installed to `~/.claude/hooks/vowen-dispatch.mts`, uses this to run a single named hook through the self-contained bundle from ANY repo session, so a concurrent `pnpm install` purge window in the vowen's live node_modules cannot crash session hooks. Contract: a name with no entry in the event's table exits `SINGLE_HOOK_NOT_FOUND_EXIT` (3) so the caller falls back to the hook's source `.mts`; the `SINGLE_HOOK_PROTOCOL` literal is embedded in the built bundle, and callers MUST probe the bundle bytes for it before passing argv[3] - an older bundle ignores the extra arg and runs the whole event's set. In-repo `settings.json` never passes argv[3]; event-wide dispatch is unchanged.

## Staleness reminder

`bundle-stale-reminder` (PostToolUse, Edit|Write) fires after an edit to the dispatcher, the dispatch table, a bundled hook source, or `_shared/`, and reminds you to rebuild. It never blocks. Rebuild with:

```sh
node .vowen/scripts/build/hook-bundle.mts
```

The bypass phrase is registered in `docs/vowen/agents.md/bypass-phrases.md` under the `hook-bundle-current` row (the canonical-phrase grammar).

## Proving the compile cache

`test/repo/integration/hook-bundle-compile-cache.test.mts` (vitest) builds the bundle, spawns the `.cjs` loader for an event, then asserts the compile-cache dir is populated under `<cache>/<v8-version>/` (cache files greater than 0). Without that file count the cache claim is unproven, so the test is the gate on the whole feature.

## No dynamic import inside a snapshotted hook

A snapshot-booted process registers NO dynamic-import callback, so any `import()` reached at runtime throws `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`. Nothing about that is loud: the blob still BUILDS, and `dispatch()` catches a throwing hook so one cannot block the dispatcher. The hook keeps working under `node index.cjs`, which is what you run by hand, and is inert under the snapshot, which is what settings.json invokes.

A since-removed SessionStart proxy-start hook sat in that state. Its `await import('node:http')` had been added to make the hook snapshot-ELIGIBLE, and it did let the blob build while breaking the hook at runtime: the fix and the bug were the same line.

Two repairs, and which is right depends on WHAT is imported:

- **A node builtin: `process.getBuiltinModule('node:x')`.** Prefer this. It is synchronous, needs no callback, and still defers a native module's bind past snapshot build, which is the property the lazy import was reaching for. The hook stays frozen and keeps the startup win.
- **A real package, or a path resolved at runtime: `@dispatch-snapshot-exclude`** in the hook's header. The maker moves it to `vowen-pack.excluded.generated.cjs`, spliced in at runtime where `import()` works. It still runs; it gives up the frozen heap, so 299 of 303 hooks staying frozen is the point.

`vowen/no-dynamic-import-in-snapshot-hook` enforces this at the edit, on the AST, scoped to a `.claude/hooks/` tree. A file carrying the exclude marker is skipped, so a helper inside an excluded hook carries the marker itself and the reason sits next to the code.

`VOWEN_HOOK_DEBUG=1` surfaces what `dispatch()` swallowed, which is the only way to see this class once it ships.

## Enforcement

`.claude/hooks/vowen/bundle-stale-reminder/` (PostToolUse, Edit|Write) fires after an edit to the dispatcher, the dispatch table, a bundled hook source, or `_shared/`, and reminds you to rebuild with `node .vowen/scripts/build/hook-bundle.mts`. Non-blocking.
