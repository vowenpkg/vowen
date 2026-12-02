# Rust vowen members

Rust repositories do not need identical source layouts, but they do follow the
same stable toolchain contract. The vowen owns the repetitive parts so a new
developer can use the same commands in every member.

## Required files

- `Cargo.toml` describes a crate or workspace.
- `Cargo.lock` freezes the dependency graph. It must be committed.
- `rust-toolchain.toml` selects an exact stable compiler (`1.100.1`). A pure Rust repository uses
  the vowen root pin. A mixed-language repository may use a repo default plus a
  more specific pin inside a Rust workspace.
- `rustfmt.toml` is vowen-owned and uses four-space indentation, the rustfmt
  default and the Rust community standard. Indent width is a per-language
  convention: TypeScript stays at two, Rust at four.
- `.cargo/config.toml` is vowen-owned and contains the dependency-soak rules.
- `.cargo/config.repo.toml` is optional. Put platform runners, target-specific
  rustflags, or other repository-only Cargo settings here. The vowen config
  includes it without giving up ownership of the security settings.

Do not add repository-specific tables directly to `.cargo/config.toml`. A
sync replaces that file byte-for-byte.

## Normal commands

```sh
pnpm run setup:rust
node .vowen/scripts/fmt/rust.mts --check
node .vowen/scripts/lint/rust.mts
pnpm run check --all
```

`setup:rust` finds every first-party Cargo manifest. For each one it finds the
nearest `rust-toolchain.toml`, installs its profile, components, and targets,
then runs `cargo fetch --locked`. It fails if a workspace has no pin; silently
using a developer's global compiler would make local and CI results differ.

`fmt-rust.mts` (`pnpm run fmt:rust`) owns `cargo fmt`; `lint-rust.mts`
(`pnpm run lint:rust`) owns `cargo clippy --workspace --all-targets --
-D warnings`. They are the sanctioned entry points: `pnpm run lint` is the
oxlint/oxfmt runner and never reads a `.rs` file, and `no-direct-linter-guard`
blocks a bare `cargo clippy` / `cargo fmt` inside a vowen repo, naming these two
in its block message.

The mutating flag differs between them, deliberately. `fmt-rust.mts` rewrites by
default and takes `--check` to verify, because a formatter's job IS the rewrite.
`lint-rust.mts` verifies by default and takes `--fix` to apply clippy's
autofixes, matching `pnpm run lint` / `pnpm run lint --fix`.

Both run from each workspace directory. That detail matters because Cargo and
rustup discover toolchain and Cargo config files from the current directory, not
from `--manifest-path` alone.

## Lint configuration and evidence

`clippy.toml` sets thresholds and API restrictions. A threshold does not enable its
lint. Select lint levels in `Cargo.toml` and check each lint's group before relying
on `clippy::all`. For shared workspace lints, put the table in
`[workspace.lints]` and enable `[lints] workspace = true` in each member.
Workspace baselines should set `disallowed_methods = "deny"`,
`needless_collect = "deny"`, and `unnecessary_to_owned = "deny"` under
`[workspace.lints.clippy]` so `clippy.toml`'s `disallowed-methods` (including
`slice::to_vec`) and needless allocation lints are enforced.

When adding a lint, use the pinned compiler to check a violating fixture and a
compliant fixture. Read the diagnostic identifier from Clippy's JSON output.
Include a member-inheritance case when the lint belongs to a workspace baseline.
An argument-builder test alone does not show that the compiler runs the lint.

Keep style and documentation findings in the existing follow-up process. Do not
enable all features or broad lint groups without checking the repository's supported
feature combinations and the existing delivery policy.

## Rust supply-chain security

Apply the controls in [Astral's supply-chain guidance](https://astral.sh/blog/securing-from-supply-chain-attacks)
using Cargo's equivalents. Keep each rule tied to its Vowen enforcement:

- **Lockfile and cooldown:** `.vowen/scripts/check/cargo-soak-config-is-current.mts`
  requires a tracked `Cargo.lock` and checks the seven-day Cargo publish-age
  configuration against `SOAK_DAYS`. `setup:rust` runs `cargo fetch --locked`,
  `.vowen/scripts/lint/rust.mts` passes `--locked` to Clippy, and
  [cargo-locked-guard](../../../../conditional/cargo/.claude/hooks/vowen/cargo-locked-guard/README.md)
  blocks direct Cargo build/test commands without it.
- **Pinned actions and downloaded tools:** follow
  [immutable references](immutable-references.md), including the human label
  form `<full-sha> # v1.2.3`. The Actions lockfile resolves symbolic workflow
  refs to commits; `.vowen/scripts/check/workflow-actions-lock-provenance-is-verified.mts`,
  `.vowen/scripts/check/external-refs-carry-sha-and-label.mts`, and
  `.vowen/scripts/check/pinned-labels-match-shas.mts` check lock coverage, SHA
  shape, and tag-to-SHA drift. External tool assets carry pinned integrity
  digests and are verified before execution.
- **Publishing:** `template/base/conditional/cargo/.github/workflows/publish-cargo.yml`
  uses crates.io OIDC, scoped to the protected `publish-cargo` environment; it
  does not store a long-lived crates.io token.

- Run dependency resolution and builds with `--locked` in CI. Run
  `cargo fetch --locked` before offline verification, then use `--locked
  --offline` for tests when the dependencies are cached. Do not let CI silently
  rewrite `Cargo.lock`.
- Cargo has no equivalent to uv's `no-build = true`: compiling a crate can run
  its `build.rs` and proc-macro code. Before adding or upgrading dependencies,
  inspect the build dependency graph with
  `cargo tree --locked --edges normal,build` and review new build-script or
  proc-macro sources alongside the lockfile changes. The PostToolUse arm of
  `template/base/conditional/cargo/.claude/hooks/vowen/cargo-locked-guard/index.mts`
  nudges on dependency/build edits with this review command; it is informational,
  not a build-script allow/deny gate. Keep untrusted pull-request builds free of
  publish credentials and other secrets.
- Cargo records registry archive checksums in `Cargo.lock`; keep the lockfile
  committed. For tools or binaries downloaded outside Cargo, verify a pinned
  digest before execution. Install Cargo tools with a pinned version and
  `--locked` using the Vowen external-tool catalog.
- Keep release jobs limited to the publishing job's OIDC permission and
  protected environment. Never add a long-lived crates.io token to CI.

Cargo verifies registry archive checksums against `Cargo.lock` during fetch;
Vowen's check requires the lock to be tracked but does not reimplement Cargo's
checksum verifier. The Cargo age gate is defense in depth, not a substitute for
reviewing a new build script or proc macro: already-locked versions remain
usable even when they are newer than the configured age window.

## Rust TUI applications

For a terminal UI written in Rust, consider [OpenTUI's Rust framework and native
build requirements](terminal-interfaces.md#rust-tui-applications). Its crates
are unpublished and need a matching native library artifact; do not assume a
Cargo dependency alone produces a runnable application. For OpenCode plugins,
use the host's pinned plugin ABI rather than the general TUI framework.

## What “uniform” means

Uniform does not mean every crate must support the same minimum Rust version.
It means every compiler choice is exact and visible, every dependency graph is
locked and soak-checked, formatting is shared, and setup uses the same declared
inputs as CI. A mixed repository can pin Rust 1.95 for one parser and another
exact version for a separate workspace when the code genuinely needs it.
