# 1 path, 1 reference (path hygiene)

A path is constructed exactly once. Everywhere else references the constructed value. This is the strict form of DRY for paths. Paths drift the easiest because they're string literals that look harmless until two of them diverge and you spend an hour finding which copy is the source of truth.

## Scope rules

- **Within a package**: Construct each path once in the base `paths.mts` or `paths/` tree. Import its definition instead of rebuilding it. Each package owns its root constants.
- **Across packages**: package B imports package A's `paths.mts` via the workspace `exports` field. Never `path.join(PKG, '..', '<sibling>', 'build', …)`.
- **Sub-packages inherit**: a sub-package's `paths.mts` `export * from '<rel>/paths.mts'` from the nearest ancestor and adds local overrides below the re-export. Don't re-derive `REPO_ROOT` / `CONFIG_DIR` / `NODE_MODULES_CACHE_DIR` (enforced by `.claude/hooks/vowen/paths-mts-inherit-guard/`).
- **Base location**: Put helpers under `.vowen/scripts/paths/` or `scripts/repo/paths/`. Do not place a `paths/` directory inside a feature.
- **Domain organization**: Follow the source domain hierarchy. Use subdirectories as needed, such as `paths/github/admin/push/`. Shared helpers can live at a common owning level, such as `paths/github/admin/locks.mts`. Helper filenames and extra grouping directories need not match source files.
- **One definition**: Every consumer imports the same path definition. Shared use does not create another copy. Keep repository root constants in the base `paths.mts`.
- **Test placement**: Tests of a path helper mirror that helper's directories. Their filenames can match the module, add a suffix, or describe the tested behavior.

- **Workflows / Dockerfiles / shell** cannot import TypeScript. Construct once and reference an output, environment variable, or shell variable.

## Paths and tests

Both layouts retain ownership and source domains. Neither requires an identical source filename.

| Rule        | Tests                                              | Path helpers                                                                      |
| ----------- | -------------------------------------------------- | --------------------------------------------------------------------------------- |
| Base        | `test/<owner>/<tier>/`                             | `scripts/<owner>/paths/`                                                          |
| Directories | Preserve every source directory.                   | Follow source domains; group shared paths at a common parent or add subdivisions. |
| Filenames   | Module name, module with suffix, or behavior name. | Name the path concern; a source filename match is optional.                       |
| Sharing     | Several tests can cover one module.                | Every consumer imports one path definition.                                       |

`paths-follow-source-domains.mts` classifies parsed path definitions before checking their location. It rejects feature-local providers, permits shared helpers at the base and grouping below a known source domain, and reports unparseable candidates as uncertain. Modules under `check/paths/` stay in the check domain; they inspect paths rather than define shared path locations.

## Canonical layout

Build outputs live at `<package-root>/build/<mode>/<platform-arch>/out/Final/<artifact>`, where `mode ∈ {dev, prod}` and `platform-arch` is the Node-style `<process.platform>-<process.arch>` (e.g. `darwin-arm64`, `linux-x64`). vowen-btm is the worked example; ultrathink follows it; smaller TS-only repos that don't fork by platform may use `'any'` as the platform-arch sentinel but keep the same nesting.

Each package's `paths.mts` (under its `scripts/` dir) exports at minimum:

- `PACKAGE_ROOT`: absolute path to the package directory
- `BUILD_ROOT`: `<PACKAGE_ROOT>/build`
- `getBuildPaths(mode, platformArch)`: returns at least `outputFinalDir` + `outputFinalFile` or `outputFinalBinary`

## Repository tool caches

Use `.cache/repo/<tool>/` for reusable repository tool downloads. Python uses `.cache/repo/python/`, with `uv/` for packages and `install/` for managed Python installations. Define these paths once in the repository's `paths.mts`.

Setup and consumers must share the same cache paths. Mutable test state stays in temporary fixtures. Follow the [shared tool cache rules](../testing/isolation.md#share-prepared-tool-caches).

## Enforcement

| Level       | Surface                                               | What it catches                                                        |
| ----------- | ----------------------------------------------------- | ---------------------------------------------------------------------- |
| Edit-time   | `.claude/hooks/vowen/path-guard/`                     | Build-path construction outside `paths.mts`                            |
| Edit-time   | `.claude/hooks/vowen/paths-mts-inherit-guard/`        | Sub-package `paths.mts` that doesn't inherit from the nearest ancestor |
| Commit-time | `.vowen/scripts/check/paths-are-canonical.mts`        | Whole-repo path-hygiene scan                                           |
| Commit-time | `.vowen/scripts/check/paths-are-constructed-once.mts` | Duplicate constructions and repo `paths.mts` inheritance chains        |
| Audit + fix | `/guarding-paths` skill                               | Interactive cleanup                                                    |

`pnpm run check:paths`, `pnpm check`, and preflight run the same aggregate entry,
`.vowen/scripts/check/paths-are-valid.mts`. Its registry runs canonicality,
domain layout, construction and inheritance, and normalization. Every check runs even when an
earlier check fails. Launch errors fail the aggregate. `--json` returns one
document with each check's exit code and captured diagnostics.

## Common mistakes

- **Recomputing a sibling's build dir.** Import from the sibling's `paths.mts` instead.
- **Hard-coding `build/dev/` or `build/prod/`.** Use `getBuildPaths(mode, ...)` so a future `--mode=staging` doesn't require N edits.
- **Constructing the same `~/.vowen/...` cache dir in 3 places.** Put it in the package's `paths.mts` when one package owns it. Put shared path behavior in the existing Vowen path module when multiple packages need it.

When in doubt: find the canonical owner and import from it.
