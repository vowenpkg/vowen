---
name: updating-coverage
description: Refresh the README coverage badge by running coverage and rewriting the shields.io badge line.
user-invocable: true
allowed-tools: Read, Bash(pnpm run cover:*), Bash(pnpm run coverage:*), Bash(pnpm run test:cover:*), Bash(node:*), Bash(git:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# updating-coverage

Runs the repo's coverage script so its generated badge matches measured coverage. Invoked directly via `/update-coverage` or as a phase of the `updating` umbrella.

## When to use

- After landing a substantial change to test coverage (added a major
  feature with tests, removed a large untested module).
- Pre-release, to refresh the public badge.
- As part of `updating` umbrella flow when the repo declares a
  coverage script.

## What it does NOT do

- **Generate coverage from scratch.** This skill consumes the output of the repo's existing coverage tooling (vitest / c8 / istanbul / node-test coverage). If no coverage script is declared in `package.json`, the skill reports that and exits.
- **Compute coverage thresholds.** The badge reflects what the
  tooling reports; tightening the threshold is a separate decision
  in the repo's vitest/c8 config.
- **Modify nested READMEs.** Only the repo-root `README.md` is
  rewritten. Nested READMEs under `packages/*` have their own
  badges and lifecycles.

## Phases

| #   | Phase     | Outcome                                                                                                                 |
| --- | --------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | Discovery | Find the coverage script in `package.json` (`cover` / `coverage` / `test:cover`, in that preference).                   |
| 2   | Run       | `pnpm run <script>`. Fail loudly if the run errors.                                                                     |
| 3   | Confirm   | A successful full coverage run refreshes the badge. Check it with `node .vowen/scripts/gen/coverage-badge.mts --check`. |
| 4   | Commit    | `docs(readme): refresh coverage badge to N%`. Direct-push per vowen norm.                                               |

The parse + rewrite math (read the summary, round the percent, pick the color bucket, edit the README) is owned by `.vowen/scripts/gen/coverage-badge.mts` and its lib `.vowen/scripts/lib/coverage-badge.mts` - the same owner the commit-time gate `.vowen/scripts/check/coverage-badge-is-current.mts` reads. The coverage entrypoint invokes the generator after a successful full run. This skill never re-derives the number or the format in shell; if it did, the badge it wrote (e.g. two decimals, a hard-coded color) would be rejected by `check --all`. The skill is orchestration over those scripts; the judgment it keeps is surfacing a real coverage-run failure.

## Phase 1: discovery

<!-- code-is-law: allow-shell -->
```sh
node -e "import('./.vowen/scripts/lib/coverage-badge.mts').then(m => { const s = m.coverageScriptName(process.cwd()); if (!s) { process.exit(1) } console.log(s) })"
```

`coverageScriptName` returns the first of `cover` / `coverage` / `test:cover` declared in `package.json`, or exits non-zero when the repo tracks no coverage. That is not a failure mode - many vowen repos don't track coverage; the skill exits cleanly.

## Phase 2: run

```sh
pnpm run <SCRIPT>
```

Use the standard pnpm runner so the repo's own env config (catalog versions, etc.) applies. A real coverage-run failure is surfaced, not swallowed - that's the judgment this skill keeps.

If the coverage resource guard stops the run, treat it as a resource stop, not
a test failure. Confirm the owned process group has exited, wait until host
pressure and headroom recover, and resume the same exact-input checkpoint when
the runner supports it. Retry with lower concurrency if the runner offers that
setting. Keep the guard enabled; do not delete valid checkpoints, reuse old
profiles across changed inputs, or kill unrelated user processes to force a
run. High swap alone is diagnostic, while the host guard's pressure and
headroom policy controls admission. See
[`docs/vowen/coverage-resource-guard-handoff.md`](../../../../../../docs/vowen/coverage-resource-guard-handoff.md)
for the Rust-specific `CARGO_BUILD_JOBS` recovery note.

## Phase 3: confirm

```sh
node .vowen/scripts/gen/coverage-badge.mts --check
```

This confirms that the badge matches `.cache/vowen/coverage/coverage-summary.json` (the `json-summary` reporter's output). A full coverage run updates the badge. A focused or diagnostic run does not.

The README badge represents source coverage only. Never use a scripts-only or source-plus-scripts aggregate for the badge. Keep scripts coverage in its separate private report.

The canonical badge line in `README.md` is the placeholder a seeded repo ships:

```markdown
![Coverage](https://img.shields.io/badge/coverage-<PCT>%25-brightgreen)
```

The script fills `<PCT>` (and updates the color); the `%25` is URL-encoded `%` and is left alone.

## Phase 4: commit

```sh
git add README.md
git commit -m "docs(readme): refresh coverage badge to <N>%"
git push origin <default-branch>
```

Direct-push per the vowen's `Commits & PRs → Push policy` rule; fall back to PR if the remote rejects.

## Output

When called via `/update-coverage`, emit a one-line summary of the integer percent before → after (read from the `--check` run). When no coverage script exists or the percentage is unchanged, exit silently.

## Related

- `.claude/skills/updating/SKILL.md`: umbrella that calls this skill when applicable.
- `.claude/skills/updating-security/SKILL.md`: sibling under `updating`.
- `template/README.md`: canonical README skeleton ships the placeholder badge.
