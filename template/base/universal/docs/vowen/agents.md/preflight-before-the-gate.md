# Preflight before the gate

Use preflight for local feedback. It reports type, integrity, and dispatch
results in one pass. Commit coherent changes without waiting for preflight.
Lint, formatting, coverage, and broad audits run as follow-ups.

Verified admins run `pnpm run ci:gates --remote` after a push. Preflight is
local feedback and does not replace that required CI verification. See [push
policy](push-policy.md).

## The command

```bash
pnpm run preflight          # local type, integrity, and dispatch feedback
pnpm run preflight --tests  # adds the local suite
```

Cheap by default on purpose: a preflight that runs the whole suite every time is
one nobody runs. Exit 0 means every stage it ran is clean and the tree is not
stale. Exit 1 lists each failed stage with its fix, together.

## What it runs, and why that list

Preflight is a local diagnostic command. It does not decide whether a commit,
push, merge, or release can proceed. Add a preflight stage by adding a row to
`STAGES` in `scripts/vowen/preflight.mts`.

| Stage               | Cost                 | Role                     | Fix                                        |
| ------------------- | -------------------- | ------------------------ | ------------------------------------------ |
| type                | cheap                | correctness check        | resolve the error(s)                       |
| hook dispatch table | cheap                | delivery integrity check | `node scripts/vowen/build/hook-bundle.mts` |
| test                | slow, `--tests` only | local verification       | fix the failing test(s)                    |

Use only `--tests` to include the suite. Preflight rejects `--full` and points
to the supported flag, so a mistaken option cannot silently skip the suite.

A stage whose `requires` path is absent is skipped and named as "not applicable
here", never silently: a member repo has no `template/base/universal`, so the dispatch
check has nothing to compare.

## Accumulate the cheap set, then fail fast

Two different behaviours, and the split is the point:

- **Required checks accumulate.** Type, integrity, and drift are independent,
  so all run and every failure is reported together. These checks also run in
  required delivery gates.
- **The slow suite fails fast locally.** Preflight runs it only when the local
  required checks pass. Required CI runs the test suite.

`scripts/vowen/pre-push-gate.mts` runs `PREPARE_STEPS` in order, then the
required verification steps. It does not run lint, formatting, or coverage.

The git pre-push hook is a separate surface. It keeps mandatory dispatch,
type, supply-chain, signature, and repository-integrity checks. Lint and
formatting run outside that gate. `.git-hooks/vowen/pre-push.mts`:

```ts
totalErrors += scanDispatchDrift()
totalErrors += scanTypeCheck()
```

Every mandatory stage runs and every failure prints in one report. A lint or
format finding appears in the separate quality workflow and does not block a
push.

<details>
<summary><b>The template trap</b> - why a preflight result can be meaningless, and the one ordering that fixes it</summary>

In the keel, `pnpm run type` and `pnpm test` read the **live** tree, while a
keel-canonical edit belongs in `template/base/universal/`. Those are different bytes until
the cascade copies one onto the other.

So a template-only edit can produce results that describe the old code:

- a **green** that proves nothing about your change, and
- a **red** that names a file whose fix you already wrote.

The second one is the expensive failure mode: it reads exactly like a real
regression, so the natural response is to fix it again.

Edit the canonical source, commit it, dogfood it, then run preflight on the
resulting tree:

```bash
# 1. edit the canonical source
$EDITOR template/base/universal/scripts/vowen/thing.mts
# 2. commit the coherent change
git add template/base/universal/scripts/vowen/thing.mts
git commit -m "fix(keel): update the keel script"
# 3. cascade template to live
pnpm run dogfood
# 4. run checks as follow-up feedback
pnpm run preflight
```

Preflight labels stale template results. Commit first, then dogfood and run
checks against the current source.

</details>

## See also

- [`code-first-then-ai`](code-first-then-ai.md) - the deterministic script is the
  primary executor.
- [`fail-fast-linter-count-is-unknowable`](../../../.claude/rules/vowen/fail-fast-linter-count-is-unknowable.md)
  - the neighbouring trap: a runner that does stop at the first failure, where
    the remaining count cannot be known.
- [`push-policy`](push-policy.md) - the gate itself, and monitoring CI to green.
