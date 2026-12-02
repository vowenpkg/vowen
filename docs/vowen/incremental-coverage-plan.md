# Incremental coverage plan

## Goal

Reuse costly test proof only when all behavior inputs match. Keep source coverage exact for current code. Reports must show which suites ran now and which came from an earlier locked receipt. Cached values show proof from their first run, not fresh measurements.

## Existing Vowen mechanisms

- `scripts/cover/native.mts` runs native suites, records V8 runs, maps them to source lines, and writes staged coverage files.
- `scripts/cover/merge.mts` checks source snapshots, merges native runs and locked runs, and keeps `src`, `scripts`, and `.vowen/scripts` scopes separate.
- `packages/check/coverage` handles locked receipt storage, merging, and gate checks.
- `.vowen/scripts/cover/shard/inventory.mts`, `shards.mts`, and `shard/gate.mts` check the exact HEAD, config/source/test lists, run lists, and report hashes for framework shards.

These tools form the base. Extend their receipt rules instead of building a second cache with weaker checks.

## Implementation sequence

Seven steps move from shard receipts to native incremental coverage:

<details><summary><b>Step-by-step rollout (7 phases)</b></summary>

1. **Inventory suite evidence.** Save one `coverage-final.json` and receipt per suite or shard before merge. Keep zero-hit lines in the current native total. Keep suite names and run results separate in the final report.
2. **Fingerprint complete inputs.** Key receipts by hashes of source files, strict mirror and `dist`, source maps, tests, fixtures, and coverage config. Include converter and observer versions, dep lock state, Node/OS/arch, and run env vars. Any changed input or unclear dep forces a cold run.
3. **Validate immutable receipts.** Save schema, suite/shard ID, first commit and time, input hashes, runtime lane, test lists, report hash, and provider ID. Write to a staging folder, then rename in one step. Broken or failed runs never overwrite a good receipt.
4. **Reuse same-head shard artifacts first.** Update the shard collector to reuse a valid receipt only when all lists, test sets, toolchain, runtime, and report hash match. Keep the exact-HEAD check and never rewrite an old receipt's head. The aggregate gate still checks that each expected shard runs once.
5. **Integrate native suite receipts.** Update `native.mts` and `merge.mts` to read a planned list of locked suite receipts. Check Istanbul counter shapes, source-map shapes, and provider ID before merging. Keep the full current total for each scope and union hit spots, never rates.
6. **Report provenance and controls.** Show `executed` or `reused`, first run commit/time, current check commit/time, cache key, and miss reason. Add a force-fresh flag. Reuse receipts for coverage only; they do not replace normal test or conformance gates.
7. **Prove equivalence before rollout.** Test cold, warm, and force-fresh reports. Require matching test sets, source spots, merged counts, and gate results. Confirm warm runs skip only the right test tasks. Test source growth, provider changes, OS swaps, and missing or extra shards. Also test duplicate receipts, bad hashes, interrupted writes, and stale heads. Measure cold/warm speed and hit rate before adding finer per-test checks.

</details>

## Focused coverage improvement loop

Start coverage work from a full, current report for the scope you change. Rank misses by missed lines, current coverage, gain per effort, and bug risk. Start with reachable zero-coverage code and small plain branches, then rebuild the list after each batch. Read missed code first, and test real behavior. Do not add filler tests, tweak skip rules, or hide total growth.

For native source loops, pass `-- --glob '*<test name>*'` to `pnpm run cover:src`, `pnpm run cover:scripts`, or `pnpm run cover:dotvowen`. Node runs matching named tests from that scope's test list. Focused output stays in `.cache/vowen/coverage/focused-native/` and never replaces the full native or combined report. The focused Istanbul map merges with the last full report to estimate line, statement, function, and branch counts. A total change, stale source snapshot, failed test, or test-list mismatch stops the estimate.

Use estimates as a shortlist, not as your coverage badge. When estimated line coverage hits 99%, the tool reruns the full native suite. It then rebuilds the scope report before it prints a verified score. Focused runs do not replace behavior, compatibility, or shard gates.

## Compatibility with Acorn AG

Acorn's Rust coverage uses LLVM line maps. Vowen uses V8/Istanbul statement, function, and branch maps. Share receipt rules and clear `executed`/`reused` reports, not the coverage file format. Keep Vowen's current checks, native coverage scopes, and OS lanes.

The Acorn AG plan lives in `../acorn-ag/docs/testing/incremental-coverage-plan.md`. Astra reviewed both plans on 2026-11-17. Astra advised starting with exact whole-suite reuse and keeping the current total and provider ID. Astra also advised waiting to add finer shard checks until cold and warm spots match.

## Initial implementation status

The framework shard collector reuses a shard only when all receipt checks pass. Its source, test, and config lists must match. Its report hashes, commit, Node version, OS, and arch must also match. It writes a reuse marker tied to the receipt hash. It also writes a `coverage-reuse.json` summary in the aggregate report folder. Pass `--force-fresh` to `cover:shard` to rerun a shard. The receipt schema is version 2, so old receipts without runtime ID fail. Native suite Istanbul receipt reuse is still planned. Current native strict mirror and compatibility checks still run as before. The focused native source and script loop now works. It uses the same strict mirror, native V8 converter, observer tracking, and exact source snapshot checks. Its reports stay in `.cache`.
