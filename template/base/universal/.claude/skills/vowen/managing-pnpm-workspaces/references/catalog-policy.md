# Catalog and package-manager policy

## Canonical ownership

The keel catalog lives at
`template/base/universal/.config/vowen/pnpm-workspace.vowen.yaml` in keel.
Its `catalog` block carries shared versions. `catalogOptional` carries versions
for consumers that declare the dependency. A catalog entry alone does not add a
dependency to every member.

Edit canonical keel files in `template/`, then dogfood. Use existing cascade
manifest readers for overrides and optional dependencies. Keep repo-owned
configuration in its declared surface. Do not use an installed mirror as the
source of a keel change.

Consumers use `catalog:`. Inspect the selected workspace projects before a
filtered command; a filter matching no project is not verification.
Run pnpm from the repository root. Use
[deduping-dependencies](../../deduping-dependencies/SKILL.md) for overrides and
duplicate trees. Preserve patch references when regenerating the lockfile.

## Manager pins and integrity

`scripts/vowen/setup/external-tools.json` supplies the exact version and platform
integrity. Its canonical copy is under `template/base/universal/`.
Download each supported asset and verify its upstream digest before recording
computed integrity. Use registry JavaScript tarballs only when a supported
platform has no binary.

`scripts/vowen/sync-package-manager-pins.mts` owns `devEngines.packageManager`
and `engines` compatibility fields. The former can be an object or an array.
Preserve supported security-backport ranges during a routine binary upgrade.
Do not introduce Corepack's `packageManager` field. Verify the selected manager
version in `pnpm-lock.yaml` separately. `pnpm run update:pnpm` installs the
verified binary and repairs that selection without temporarily changing the
compatibility range. Use this command when the tool pin is new but the lockfile
still selects an older pnpm. The package-manager parity check reports that drift.

Check the active managed launcher after reconciliation. A verified cached binary
can repair the lockfile while the managed rack still contains another version.
Compare the launcher version, rack version, exact tool pin, and lockfile selection.
Use the supported installer to resolve differences before reporting completion.

npm has a separate installer in `scripts/vowen/setup/lib/install-npm.mjs`, called
by `scripts/vowen/setup/tools.mjs`. `update:pnpm` does not update npm.
Use the [tool procedure](../../updating/reference.md#tool-pins-and-installed-tools)
for npm and security-tool installation.

Respect the keel soak window. An explicitly authorized early upgrade uses the
existing dated exception mechanism for that version. Keep publication dates and
expiry consistent across tool and workspace metadata.

## Python and Cargo

[pnpm 12.4](https://github.com/pnpm/pnpm/releases/tag/v12.4.0) adds opt-in
`python.enabled` and `cargo.enabled` settings. Python uses `pyproject.toml`,
`pylock.toml`, and a managed `.venv`. Cargo supports crates.io and custom sparse
registries through `cargo.indexUrl`.

A pnpm upgrade alone does not enable these settings. Enabling either ecosystem
requires checking existing keel setup, lockfile, soak, registry, and offline
install rules. Keep credentials in supported credential stores or environment
variables, never workspace configuration or logs.

## Verification

Reconcile manifests and lockfiles together, then run a frozen install. Validate
offline installation separately with a populated store. Run the repository's
prepare/setup entry when installation skips cached lifecycle work.
Use keel checks for package-manager parity
and workspace installation, plus tests for changed behavior.

See [updating](../../updating/reference.md) for supported scripts and MCP tools.
