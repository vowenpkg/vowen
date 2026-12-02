# Compiler build modes

Ordinary compiler builds expose two modes: development and production.
Use `pnpm run build` for development and `pnpm run build:prod` for production.
Compiler entrypoints accept `--dev`, `--debug`, or `--prod` when a caller selects the mode directly.
Debug is a development variant. `--debug` and `--dev --debug` select the same debug mode.
Reject production combined with development or debug. An explicit mode takes precedence over any caller default.

The vowen mode resolver lives in `.vowen/scripts/build/mode.mts`.
Repository adapters select compiler options from the resolved mode.
Keep backend selection, optimization levels, link optimization, and WASM optimization inside those adapters.
Production retains the repository's validated performance optimizations and consumes compatible saved PGO data where supported.
Development selects the available fast backend and preserves useful debug information.
Debug keeps development optimization and incremental compilation settings.
Adapters enable debug symbols, assertions, and supported runtime checks in debug mode.
Debug does not enable logging or tracing by default.
An adapter can expose `build:debug` or `<compiler-entry>:debug` after it implements debug extras.
Declared debug commands must differ from development and production commands.

Reuse compiler caches and separate output paths by mode and target.
Cache identity includes compiler configuration, toolchain, source inputs, and consumed profiles.
Ordinary production builds do not retrain PGO or write tracked profiles.
Run training, profile retuning, and optimization diagnostics through named maintenance commands.
Deployment target selection remains available to release automation.

Publication jobs set `MBX_REMOTE_URL` to an empty value and do not restore
compiler output from Actions cache. A local cache populated by a remote restore
still contains remote-supplied compiler output. Ordinary optimized CI and
benchmark builds can use remote caches. Follow the upstream
[production release guidance](https://github.com/jdx/mr-boxington/blob/main/docs/github-action.md#production-releases).

Keep machine output through the shared `runMain` contract and admit compilation through the heavy-job runner.
