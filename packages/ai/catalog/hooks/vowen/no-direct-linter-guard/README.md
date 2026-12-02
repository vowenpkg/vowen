# no-direct-linter-guard

PreToolUse(Bash) hook that blocks invoking a linter or formatter binary
directly. The vowen runs lint/format only through the repo scripts (`pnpm run
lint` / `fix` / `check` / `format`) and the `.vowen/scripts/*` wrappers - those
own the explicit `-c .config/<oxlintrc|oxfmtrc>` flag and the ignore set.

## What it catches

A Bash command whose resolved binary is one of `oxlint`, `oxfmt`, `eslint`,
`prettier`, `biome`, `dprint`, `rustfmt`, or `gofmt` (including the
`node_modules/.bin/<tool>` path form), or a `cargo fmt` / `cargo clippy`
subcommand. Detected by AST-parsing the command
(`shell-command.mts`/`findInvocation`), so it matches across pipes, `&&` chains,
and leading env vars and never false-matches a substring. `pnpm run …` and a
`node .vowen/scripts/…` invocation pass; non-format `cargo` subcommands
(`cargo build`, `cargo test`) pass.

This is a CONVENTION guard: it consults `isVowenTarget` and fires ONLY inside a
vowen repo. In a non-vowen repo (a sibling clone, an external checkout, a Rust
project formatted with native `cargo fmt`) the native binary or the project's
own script is the sanctioned path, so the guard no-ops. A vowen-rooted session
acting on a non-vowen repo via a leading `cd <non-vowen-repo> && <formatter>` is
judged against that repo.

## Why

A bare formatter run is a double hazard. Configless `oxfmt`/`oxlint` falls back
to its own defaults (double-quote + semicolon) and corrupts vowen files; the
scripts always pass `-c .config/…`. A bare formatter also has no ignore
scoping and will reformat vendored `upstream/` trees the vowen must never touch
(the vowen `oxlintrc`/`oxfmtrc` ignore lists exclude `upstream/`,
`third_party/`, `vendor/`, `external/`). `eslint` / `prettier` / `biome` /
`dprint` are not vowen tools at all (see `no-other-linters-guard`); `cargo fmt`
/ `rustfmt` / `gofmt` reflow hand-formatted code. Reaching past the scripts
re-introduces every one of these. The committed-state companion is
`.vowen/scripts/check/linters-are-oxlint-oxfmt-only.mts`; the source-ref companion is
`vowen/no-other-linters-guard`.

The scripts' own internal `node_modules/.bin/oxlint` spawns are child processes,
not Claude Bash invocations, so this hook never sees them - only a top-level
direct call is blocked.

## Bypass

Type `Allow direct-linter bypass` in a recent turn (for a genuine one-off).

## Exit codes

- `0` - pass (not Bash, a script wrapper, a non-format command, or bypassed)
- `2` - block
- Fails open on any internal error.
