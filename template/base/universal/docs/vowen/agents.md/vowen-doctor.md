# keel-doctor

## CLI repair contract

Every user-facing CLI in keel and keel provides `doctor` and `doctor --fix`.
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

The keel regression suite lives in `test/repo/unit/doctor-main-in-process.test.mts`.
It exercises the keel doctor's catalog repair through `main()` and checks repeated repair without another write or install.
These tests verify the keel implementation. Each product CLI must test its own doctor behavior.
Implementation review checks this requirement when a CLI changes.
No repository-wide command inventory currently proves that every existing CLI implements this contract.

## Keel implementation

`scripts/vowen/doctor.mts` - a cascade-resident health check that diagnoses and
repairs onboarding gaps that break `pnpm install` in a keel member but that the
commit-cascade cascade does not catch.

## Gap classes

### Gap 1 - catalog-reference-without-entry (auto-fixable)

A workspace package.json declares `"<dep>": "catalog:"` (or
`"catalog:<named>"`) without a matching entry in the repo's
`pnpm-workspace.yaml` `catalog:` block. pnpm rejects the install with
`ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC`.

Root cause: some catalog names are optional keel names - version-locked only
when the dep is present, never injected by the cascade. A repo can therefore
carry the dependency reference without the catalog entry.

Auto-fix: the doctor resolves the version from the cascaded keel catalog
(`pnpm-workspace.vowen.yaml`) - its `catalog:` block (keel-canonical names)
and `catalogOptional:` block (optional names like `rolldown` and `vite`) - and
splices the entry into `pnpm-workspace.yaml` sorted, using `spliceCatalogEntry`.

If the dep is not a known keel catalog name, or the ref targets a named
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
- A note that the durable keel-wide fix is updating the keel's canonical
  release-age annotation source and re-cascading.

The trust gate (`minimumReleaseAge`) is keel-owned and review-gated. The
doctor never auto-applies soak excludes.

## Version source

`pnpm-workspace.vowen.yaml` - cascaded byte-identical from the keel to
every keel member. Two blocks:

- `catalog:` - keel-canonical names (present in every repo).
- `catalogOptional:` - optional names (`rolldown`, `vite`); version-locked when
  present, never injected by the cascade.

`loadOptionalCatalogEntries()` in `scripts/repo/commit-cascade/manifest/catalog.mts`
reads the `catalogOptional:` block as its version source of truth.

## Run modes

| Command                                         | Effect                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| `node scripts/vowen/doctor.mts`                 | Diagnose only. No FS writes, no network. Exit 1 if any finding.            |
| `node scripts/vowen/doctor.mts --fix`           | Auto-fix Gap 1 (catalog entries). Run probe install if fixes were applied. |
| `node scripts/vowen/doctor.mts --probe-install` | Run probe install unconditionally.                                         |
| `pnpm run fix --all`                            | Runs `doctor --fix` automatically after deterministic fixers, before AI.   |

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
(`scripts/repo/commit-cascade/manifest/release-age-annotations.mts`) is
keel-owned and review-gated. A member-side auto-add would desync the
canonical annotation source and weaken the trust gate. The doctor will promote
to auto-fix if and when the annotation source becomes a cascaded artifact.
