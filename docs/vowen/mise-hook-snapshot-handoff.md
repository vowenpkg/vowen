# Mise hook snapshot handoff

## Goal

Finish and test the switch from Vowen's custom C snapshot launcher to Mise's command wrapper for hook snapshots.

## Starting repository state

- Repository: `/Users/jdalton/projects/vowen`
- Branch: `main`
- Latest commit: `0b982002` - `Consolidate Vowen main changes`
- `origin/main` is in sync with local `main`.
- History was squashed to one commit above the base and force-pushed.

## Work completed

- Removed the custom C launcher and loader paths.
- Set up the `vowen-hook-snapshot` Mise wrapper and wired hook settings to `vowen-hook-snapshot <Event>`.
- Added a positional `VOWEN_SNAPSHOT_PROBE` argument to check that the snapshot blob boots.
- Added an isolated Mise wrapper smoke check and unit tests for dispatch command wiring.
- Added no migration or fallback path for the old launcher.

## Verification completed

- `node_modules/.bin/vitest run test/.vowen/scripts/hooks/wiring.test.mts` - passed, 2 tests.
- `VOWEN_TEST_MISE_BIN=/tmp/mise-2026.11.8 node .vowen/scripts/check/mise-snapshot-wrapper.mts` - passed snapshot build, wrapper probe, and argument forwarding.
- `git diff --check` - passed before commit.

The smoke check used the standalone Mise binary. On this host, the `mise` command is a policy shell wrapper. It forces safe mode and drops the wrapper command name when it restarts Mise.

## Follow-up

## Continuation (2026-11-23)

- The isolated Mise wrapper smoke check passes. It tests snapshot build, probe, and positional argument forwarding.
- `scripts/quality/dogfood.mts` passes after formatting the authored files.
- Focused Node tests pass for snapshot readiness, hook output, pack-version build, and quality-fix behavior (28 tests total). The snapshot toolkit argument-forwarding suite passes on its own (9 tests).
- Fixed the old CLI snapshot probe to take the same positional `VOWEN_SNAPSHOT_PROBE` argument as the Mise wrapper. Its readiness test now runs a real deserialize-main callback.
- Fixed snapshot build config paths. Pack-version generation now creates missing output folders.
- The full root test run is not done yet. Its snapshot readiness test passes on its own. The slow `daemon.test.mts` worker did not finish in the full run.
- Building the real hook bundle from `packages/ai/catalog/hooks/vowen` reaches Node's snapshot build. Node 26.13.1 then aborts with `CheckGlobalAndEternalHandles failed`. Real hook-dispatch parity is not tested yet. No settings were wired in that run.

### Remaining

Find and remove the native handle that aborts the full snapshot build. Then run the full dispatch parity check against the baseline. Keep the compile-cache path as the fallback until the production bundle builds and passes parity.
