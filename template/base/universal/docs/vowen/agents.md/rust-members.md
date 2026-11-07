# Rust keel members

Rust repositories do not need identical source layouts, but they do follow the
same toolchain contract. The keel owns the repetitive parts so a new
developer can use the same commands in every member.

## Required files

- `Cargo.toml` describes a crate or workspace.
- `Cargo.lock` freezes the dependency graph. It must be committed.
- `rust-toolchain.toml` selects an exact compiler. A pure Rust repository uses
  the keel root pin. A mixed-language repository may use a repo default plus a
  more specific pin inside a Rust workspace.
- `rustfmt.toml` is keel-owned and uses four-space indentation, the rustfmt
  default and the Rust community standard. Indent width is a per-language
  convention: TypeScript stays at two, Rust at four.
- `.cargo/config.toml` is keel-owned and contains the dependency-soak rules.
- `.cargo/config.repo.toml` is optional. Put platform runners, target-specific
  rustflags, or other repository-only Cargo settings here. The keel config
  includes it without giving up ownership of the security settings.

Do not add repository-specific tables directly to `.cargo/config.toml`. A
cascade replaces that file byte-for-byte.

## Normal commands

```sh
pnpm run setup:rust
node scripts/vowen/fmt-rust.mts --check
node scripts/vowen/lint-rust.mts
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
blocks a bare `cargo clippy` / `cargo fmt` inside a keel repo, naming these two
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

When adding a lint, use the pinned compiler to check a violating fixture and a
compliant fixture. Read the diagnostic identifier from Clippy's JSON output.
Include a member-inheritance case when the lint belongs to a workspace baseline.
An argument-builder test alone does not show that the compiler runs the lint.

Keep style and documentation findings in the existing follow-up process. Do not
enable all features or broad lint groups without checking the repository's supported
feature combinations and the existing delivery policy.

## What “uniform” means

Uniform does not mean every crate must support the same minimum Rust version.
It means every compiler choice is exact and visible, every dependency graph is
locked and soak-checked, formatting is shared, and setup uses the same declared
inputs as CI. A mixed repository can pin Rust 1.95 for one parser and another
exact version for a separate workspace when the code genuinely needs it.
