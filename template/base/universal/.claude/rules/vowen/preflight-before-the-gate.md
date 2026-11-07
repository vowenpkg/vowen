# Preflight before the gate

A gate is a **backstop**, not a discovery tool. Run the checks it runs,
locally, in one pass, and fix the whole set before you invoke it.

## The rule

- **Never use `git push` (or CI) as your error-discovery loop.** Run
  `pnpm run preflight` first: lint+format, type, and hook-dispatch drift, with
  **every** failure reported together.
- **Accumulate the cheap checks, fail fast before the slow one.** The full
  suite (`--tests`, `cover`) runs only once the cheap set is clean - a suite
  verdict gathered beside a lint red is discarded the moment the red is fixed
  and everything re-runs.
- **The gate was never hiding anything.** `.git-hooks/vowen/pre-push.mts`
  accumulates every stage; it does not stop at the first failure. Read the
  whole block it prints before changing anything.
- **A `template/` edit is unverifiable until it cascades.** `pnpm run type`
  and `pnpm test` read the live tree; the mirrors are `chmod 0o444`, so the
  cascade is the only way to move them and refuses while `template/` is
  dirty. Order: edit template → commit → `pnpm run dogfood` → verify.
- **When a gate does block, harvest it** - read every line, fix as one batch.
  Re-running to see what's next is the anti-pattern.

## Enforcement

- `pnpm run preflight` (`scripts/vowen/preflight.mts`) is the deterministic
  executor: one command, the whole set, one report.
- `preflight-before-push-nudge` fires on a `git push` with no same-session
  preflight receipt.

## Why

Measured in one session: five push attempts to land one change, each
surfacing one more error, every cycle paying the full gate - the same set was
available locally the whole time for the cost of a single run.
