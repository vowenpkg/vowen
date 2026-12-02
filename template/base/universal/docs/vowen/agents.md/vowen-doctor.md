# vowen-doctor

## CLI repair contract

Every user-facing CLI in vowen and vowen provides `doctor` and `doctor --fix`.
Package-script interfaces expose `pnpm run doctor` and `pnpm run doctor --fix`.
Internal helpers can share the parent CLI's doctor.

`doctor` diagnoses supported setup failures without changing state.
`doctor --fix` performs safe, bounded repairs and checks the resulting state.
Report each repair action. Repeated repair runs must leave healthy state unchanged.
Return nonzero for unresolved failures or results that cannot be verified.
Give a concrete recovery step when automatic repair is unavailable.
An empty repair handler does not satisfy this contract.

Preserve authentication requirements and security boundaries during repairs.
Do not expose credentials, weaken authentication, or change unrelated settings.
Credential mutation retains the required foreground terminal and fresh biometric approval.
Do not acquire secrets during diagnostics.

## Behavior verification

Test the real command dispatcher against isolated state.
Cover healthy state, diagnosis without mutation, repair, subsequent diagnosis, and repeated repair without writes.
Cover failed repair, unavailable dependencies, manual recovery, and denied authorization where applicable.
Tests must detect a handler that reports success without repairing the fixture.
Keep native authentication checks behind their existing platform verification gates.

The vowen regression suite lives in `test/repo/unit/doctor-main-in-process.test.mts`.
It exercises the vowen doctor's catalog repair through `main()` and checks repeated repair without another write or install.
These tests verify the vowen implementation. Each product CLI must test its own doctor behavior.
Implementation review checks this requirement when a CLI changes.
No repository-wide command inventory currently proves that every existing CLI implements this contract.

## Vowen implementation

`.vowen/scripts/doctor.mts` - a sync-resident health check that diagnoses and
repairs onboarding gaps that break `pnpm install` in a vowen member but that the
commit-sync sync does not catch.

## Gap classes

### Gap 1 - catalog-reference-without-entry (auto-fixable)

A workspace package.json declares `"<dep>": "catalog:"` (or
`"catalog:<named>"`) without a matching entry in the repo's
`pnpm-workspace.yaml` `catalog:` block. pnpm rejects the install with
`ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC`.

Root cause: some catalog names are optional vowen names - version-locked only
when the dep is present, never injected by the sync. A repo can therefore
carry the dependency reference without the catalog entry.

Auto-fix: the doctor resolves the version from the synced vowen catalog
(`pnpm-workspace.vowen.yaml`) - its `catalog:` block (vowen-canonical names)
and `catalogOptional:` block (optional names like `rolldown` and `vite`) - and
splices the entry into `pnpm-workspace.yaml` sorted, using `spliceCatalogEntry`.

If the dep is not a known vowen catalog name, or the ref targets a named
catalog, the doctor reports the gap with the exact fix the operator must apply.
It never guesses a version.

### Gap 2 - soak-window install failure (report-only)

After catalog gaps are fixed, `pnpm install` can still fail with
`ERR_PNPM_NO_MATURE_MATCHING_VERSION` when a (transitive) dep resolves within
the 7-day `minimumReleaseAge` soak window and is not in
`minimumReleaseAgeExclude`.

The doctor reports these loud with:

- The exact annotated bullet to add to `pnpm-workspace.yaml`.
- The `pnpm view <name> time --json` command to get the publish date.
- A note that the durable vowen-wide fix is updating the vowen's canonical
  release-age annotation source and re-syncing.

The trust gate (`minimumReleaseAge`) is vowen-owned and review-gated. The
doctor never auto-applies soak excludes.

## Version source

`pnpm-workspace.vowen.yaml` - synced byte-identical from the vowen to
every vowen member. Two blocks:

- `catalog:` - vowen-canonical names (present in every repo).
- `catalogOptional:` - optional names (`rolldown`, `vite`); version-locked when
  present, never injected by the sync.

`loadOptionalCatalogEntries()` in `scripts/repo/commit-sync/manifest/catalog.mts`
reads the `catalogOptional:` block as its version source of truth.

## Run modes

| Command                                          | Effect                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `node .vowen/scripts/doctor.mts`                 | Diagnose only. No FS writes, no network. Exit 1 if any finding.            |
| `node .vowen/scripts/doctor.mts --fix`           | Auto-fix Gap 1 (catalog entries). Run probe install if fixes were applied. |
| `node .vowen/scripts/doctor.mts --probe-install` | Run probe install unconditionally.                                         |
| `pnpm run fix --all`                             | Runs `doctor --fix` automatically after deterministic fixers, before AI.   |

## Exit contract

- Exit 0: no findings, or all fixable findings were applied and no unfixed
  findings remain.
- Exit 1: any unfixed finding (including fixable-but-unapplied in diagnose
  mode, and report-only soak findings).

## Findings format

Each finding uses the four-ingredient error format:

```text
What:  <short phrase describing the problem>
Where: <file path or config key>
Saw:   <what was observed vs. what is required>
Fix:   <actionable fix, multi-line if needed>
```

## Why soak is report-only

The soak-exclude annotation source
(`scripts/repo/commit-sync/manifest/release-age-annotations.mts`) is
vowen-owned and review-gated. A member-side auto-add would desync the
canonical annotation source and weaken the trust gate. The doctor will promote
to auto-fix if and when the annotation source becomes a synced artifact.
