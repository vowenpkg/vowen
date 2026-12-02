# Code first, then AI

A codified procedure's **deterministic script is the primary executor**. AI is
a fallback the script explicitly hands off to - never the primary path, never
a substitute for running (or fixing) the script.

## The rule

- **Run the script, don't hand-do it.** If an operation has a script - release
  bump + CHANGELOG (`bump.mts`), gh-aw action-pin sync
  (`sync-gh-aw-action-pins.mts`), sync (`scripts/repo/sync.mts all`), lint-fix
  (`pnpm run fix`), lockfile regen - run that script. Never perform the
  operation by hand or with an AI step the script already owns.
- **A script must fail LOUD, never false-green.** A reconcile/sync/generate
  script that can't resolve exits non-zero with What/Where/Saw-vs-wanted/Fix -
  never reports success or silently no-ops.
- **AI only where the script cedes.** `ai-lint-fix` runs deterministic
  `lint --fix` first and spawns AI only for the custom `vowen/*` rules oxlint
  can't autofix.
- **Don't hand-format around a failing codegen step.** Fix the generator's own
  format/lint call - never hand-run `prettier`/`oxfmt`/`eslint` to paper over
  it; `no-direct-linter-guard` blocks the direct call in a vowen repo.
- **Don't hand-edit a script-owned artifact** (`CHANGELOG.md`, the lockfile,
  generated output) to dodge a wrong script. Fix the script instead.

## Why

When a deterministic path exists, exhaust it before deferring to AI. AI is
non-deterministic and exactly where hand-fumbling creeps in; code that works
the same in CI and locally is the contract, and AI fills only the gaps code
explicitly leaves. (Incident: a registry-pin sync reported "all pins match"
while pointing a repo at a broken reusable workflow, shipping red CI
vowen-wide for two weeks - the fix was a green-gate that fails loud on a red
source.)
