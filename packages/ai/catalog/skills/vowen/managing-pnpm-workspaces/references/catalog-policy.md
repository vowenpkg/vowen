# Catalog and package-manager policy

## Canonical ownership

The vowen catalog lives at
`.config/pnpm-workspace.vowen.yaml` in vowen.
Its `catalog` block carries shared versions. `catalogOptional` carries versions
for consumers that declare the dependency. A catalog entry alone does not add a
dependency to every member.

Edit canonical vowen files in `template/`, then dogfood. Use existing sync
manifest readers for overrides and optional dependencies. Keep repo-owned
configuration in its declared surface. Do not use an installed mirror as the
source of a vowen change.

Consumers use `catalog:`. Inspect the selected workspace projects before a
filtered command; a filter matching no project is not verification.
Run pnpm from the repository root. Use
[deduping-dependencies](../../deduping-dependencies/SKILL.md) for overrides and
duplicate trees. Preserve patch references when regenerating the lockfile.

## Manager pins and integrity

`.vowen/scripts/setup/external-tools.json` supplies the exact version and platform
integrity. Its canonical copy is under `template/base/universal/`.
Download each supported asset and verify its upstream digest before recording
computed integrity. Use registry JavaScript tarballs only when a supported
platform has no binary.

<details><summary><b>Pin ownership, reconciliation, npm installer, and soak rules</b></summary>

`.vowen/scripts/sync/package-manager-pins.mts` owns `devEngines.packageManager`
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

npm has a separate installer in `.vowen/scripts/setup/lib/install-npm.mts`, called
by `.vowen/scripts/setup/tools.mts`. `update:pnpm` does not update npm.
Use the [tool procedure](../../updating/reference.md#tool-pins-and-installed-tools)
for npm and security-tool installation.

Respect the vowen soak window. An explicitly authorized early upgrade uses the
existing dated exception mechanism for that version. Keep publication dates and
expiry consistent across tool and workspace metadata.

</details>

## Workspace settings for pnpm 13

Align `pnpm@12.30.1` workspace configuration with pnpm 13 defaults without migrating to pnpm 13 alpha:

- Use `virtualStoreType: global` instead of `enableGlobalVirtualStore: true` (or `virtualStoreType: project` instead of `false`). Do not set both keys in the same `pnpm-workspace.yaml` file.
- Set `autoDedupe: true`, `addMissingPeerTypes: true`, `failIfNoMatch: true`, `saveTypes: false`, and `lockfile: { includeResolutionSettings: true }`.
- Use `permissions:` (`<pkg>: { build: true }`) instead of `allowBuilds:` or `onlyBuiltDependencies*` / `neverBuiltDependencies` / `ignoredBuiltDependencies`.
- Use `overrides` with `:peer` selectors instead of `peerDependencyRules`, and avoid `$var` override references:

```yaml
overrides:
  'typescript:peer': '5 || 6 || 7'
```

- Keep all existing pnpm pins at `>=12.30.1` when adopting `permissions:` or `lockfile.includeResolutionSettings: true`. Older pnpm releases reject those keys or ignore resolution settings. Bump any existing `package.json` `"packageManager"`, `engines.pnpm`, `devEngines.packageManager`, and `.github/workflows/*.yml` pins (`pnpm@<ver>`, `pnpm/action-setup` `version`, `PNPM_VERSION`) to `>=12.30.1` without introducing `"packageManager"` where absent.
- Exclude unpublished workspace-local `optionalDependencies` (such as napi-rs platform-companion packages not yet published to npm) with pnpm 13 `:optional` overrides instead of removed `ignoredOptionalDependencies`. Without an override, `pnpm@12.30.1` fails resolution with `ERR_PNPM_FETCH_404`:

```yaml
overrides:
  '@scope/native-darwin-arm64:optional': '-'
  '@scope/native-linux-x64-gnu:optional': '-'
```

`scripts/update/pnpm/migrate-workspace.mts` automates workspace migration, bumps existing `<12.30.1` manifest floors, warns on stale `<12.30.1` workflow pins, and generates `':optional': '-'` overrides for unpublished workspace-local `optionalDependencies`.

`check-pnpm-workspace.mts` checks `virtualStoreType` values and warns on legacy
`enableGlobalVirtualStore`, `peerDependencyRules`, `$var` override references, and pnpm 13-removed keys. `scripts/update/dep/bump.mts`
updates `:peer` overrides and still supports legacy `peerDependencyRules` during
migration.

For pnpm `>=12.30.1` static patch packs, declare integrity-pinned packages under
top-level `configDependencies` and select imported keys under top-level `include`
(for example, `include: { '@vowen/security-patches': [patchedDependencies] }`).
Static config packages declare `"pnpm": { "config": "./patches/config.yaml" }` in
`package.json` instead of shipping a nested `pnpm-workspace.yaml`. When setting a
default `patchedDependencies.unused` mode (`error`, `warn`, or `ignore`), nest
patch entries under `patchedDependencies.rules`.

## Python and Cargo

[pnpm 12.4](https://github.com/pnpm/pnpm/releases/tag/v12.4.0) adds opt-in
`python.enabled` and `cargo.enabled` settings. Python uses `pyproject.toml`,
`pylock.toml`, and a managed `.venv`. Cargo supports crates.io and custom sparse
registries through `cargo.indexUrl`.

A pnpm upgrade alone does not enable these settings. Enabling either ecosystem
requires checking existing vowen setup, lockfile, soak, registry, and offline
install rules. Keep credentials in supported credential stores or environment
variables, never workspace configuration or logs.

## Verification

Reconcile manifests and lockfiles together, then run a frozen install. Validate
offline installation separately with a populated store. Run the repository's
prepare/setup entry when installation skips cached lifecycle work.
Use vowen checks for package-manager parity
and workspace installation, plus tests for changed behavior.

See [updating](../../updating/reference.md) for supported scripts and MCP tools.
