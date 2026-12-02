# Updating reference

## Select the existing runner

Run commands from the repository root. Inspect `--describe` and `--help`;
do not assume every runner accepts `--dry-run`.

<details><summary><b>Entry points, MCP routing, and update scopes</b></summary>

| Requested work                           | Entry point                              |
| ---------------------------------------- | ---------------------------------------- |
| Full dependency maintenance              | `pnpm run update`                        |
| Stale patch keys only                    | `pnpm run update --patches-only`         |
| One ecosystem                            | `.vowen/scripts/update/<ecosystem>.mts`  |
| Recheck pinned tool provenance           | `pnpm run integrity-refresh --no-commit` |
| Synchronize manager compatibility fields | `pnpm run sync-package-manager-pins`     |
| Refresh the pinned vowen payload         | `pnpm run vowen:update`                  |
| Lockstep dependencies                    | `pnpm run lockstep`                      |

For pnpm lockfile reconciliation, run `pnpm run update:pnpm`.

Ask Vowen MCP `recommend_mcp` first for a read-only route. It reports verified
package scripts, configured MCP candidates, and explicitly cataloged workflows
with evidence and any unavailable or ambiguous branches. It never runs a
recommendation. Prefer the exact package script over a workflow when both fit;
use `weekly-update:ci` only for the scheduled weekly update operation, and
`sweep-jobs.yml` only when the requested operation is a full run or cache sweep.
An unscoped request such as “update” needs an exact operation and target before
choosing a route.

Use a package script when one wraps the selected file. `integrity-refresh`
checks object-form provenance and can update dates; it skips string-only SRI
rows. It does not select an arbitrary requested version or rehash every binary.
In vowen, pass `--tools-file` with the canonical
`.vowen/scripts/setup/external-tools.json` path.
Use the tool updater's asset verification for binary integrity changes.
The umbrella update has no preview mode. Individual ecosystem runners expose
their own preview options.

`.vowen/scripts/update.mts` owns the full update sequence. Do not duplicate its
taze, catalog, alias, patch, install, ecosystem, telemetry, or payload steps in
shell. Ecosystem failures can be nonfatal. Inspect those results before claiming
the requested maintenance completed.

For security alerts, use [updating-security](../updating-security/SKILL.md).
For lockstep changes, use [updating-lockstep](../updating-lockstep/SKILL.md).
Lockstep exit 0 means no drift, exit 1 means a failed check, and exit 2 means
drift requiring review. Respect each row's upgrade policy.

</details>

## Tool pins and installed tools

The exact tool manifest and the installed executable are separate state.
Verify both for pnpm, npm, and security tools.

<details><summary><b>Manifest update, installation, and verification steps</b></summary>

1. Locate the tool's owning `external-tools.json` through the existing ownership
   check. Bootstrap tools use `.vowen/scripts/setup/external-tools.json`.
   Security tools can use `.claude/hooks/vowen/setup-security-tools/external-tools.json`.
   In vowen, edit the matching canonical path under `template/base/universal/`.
2. Preview with `.vowen/scripts/external-tools/update.mts --target <manifest>`.
   `--target` selects a whole manifest, not one tool. Inspect the planned scope.
   Apply with `--apply` only when the requested scope includes those changes.
   Keep exact versions, supported platform assets, integrity, and soak metadata together.
3. Install the selected version through its existing setup owner.
   `pnpm run update:pnpm` owns pnpm reconciliation.
   `.vowen/scripts/setup/tools.mts` owns npm installation through `install-npm.mjs`.
   `pnpm run setup-security-tools` installs and verifies security tools.
   Ordinary tool maintenance does not require credential rotation flags.
4. Verify the managed launcher path and its reported version.
   A successful download or manifest edit does not establish activation.
   Retain Vowen Firewall routing when checking package-manager launchers.
5. Run focused installer tests and relevant soak, integrity, and tool-parity checks.
   Verify frozen installation when package-manager or dependency resolution changed.
   Report skipped or failed tools individually.

The hook-local `setup-security-tools/update.mts` sweeps its security manifest.
The general `external-tools/update.mts` owns cross-manifest updates and supports
preview and explicit application. Use one updater for the requested scope.
Do not run both sweeps by default.

Every new or changed executable helper needs focused unit tests.
Reuse existing `.mts` runners before adding another maintenance script.

</details>

## Vowen MCP

Discover tools exposed by the active vowen server. Use only available tools.
The server exposes specific vowen capabilities; it is not a generic shell,
package-script runner, or GitHub Actions dispatcher. For a remote operation,
first check whether the repository has a canonical package script and use that
script when it exists. Vowen MCP does not replace that workflow. The server has
no update, install, lockstep, or skill-execution tool.

| Purpose                      | Vowen tool                                                       |
| ---------------------------- | ---------------------------------------------------------------- |
| Find the canonical owner     | `file_ownership({query: "owner", path: "<repo-relative-path>"})` |
| Inspect concurrent claims    | `list_claims({})`                                                |
| Diagnose authentication      | `auth_status({})`                                                |
| Check manager fields         | `check({check: "package-manager-pins-are-synced"})`              |
| Check installed dependencies | `check({check: "workspace-installation"})`                       |
| Type checking                | `check_types({})`                                                |
| Run a focused test           | `run_tests({file: "<test-path>"})`                               |
| Run preflight without tests  | `preflight({withTests: false})`                                  |

Use `claim_paths` and `release_paths` for coordinated edits when available.
Use repository scripts when the matching MCP tool is unavailable.
MCP `lint` with `fix: true` runs the vowen doctor. `coverage_report` runs full
coverage, including with `summary: true`. Use these only for the intended scope.

## Verification and landing

Keep catalogs, overrides, patch references, tool pins, and lockfiles consistent.
Run a frozen install after reconciliation. For offline validation, populate the
store first, then run a separate frozen offline install. Missing cached packages
do not establish a lockfile defect.

Tests mock outward requests or use local servers. Maintenance downloads are
separate from tests. Installation with ignored lifecycle scripts is not a
complete setup check.

After a pnpm pin changes, use `pnpm run update:pnpm`. It repairs an old manager
selection even when the external-tool updater finds no newer release. It
preserves compatibility ranges and the application dependency documents.
Use `--offline` after the binary and registry packages are cached. Treat a
reconciliation failure as an incomplete update, not a successful tool bump.

Run relevant soak, integrity, telemetry, and package-manager parity checks.
Dogfood shared template changes before testing live scripts. Review the diff,
stage explicit owned paths, and commit those paths. Fix forward on failure.
Broad manifest globs can include another session's work.

Report remaining failures with their script or issue handle. Keep thresholds
and checks enabled.
