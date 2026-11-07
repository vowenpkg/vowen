# Pre-commit time gate

The pre-commit hook runs fast security checks only. Target 2.5 seconds or less;
this is a target, not a measured duration. It must not run lint, tests, type
checks, builds, or coverage. Quality validation runs after the commit in
explicit validation commands and CI.

## The rule

- **Keep security checks synchronous.** The hook checks the staged index for
  secrets, signing configuration, destructive deletions, and worktree scope.
  These checks block unsafe commits.
- **Keep quality work after the commit.** Lint and tests can start toolchains,
  workers, and package-manager services. Run them through explicit validation
  commands or CI, where their result is reported as a quality verdict.

## Enforcement

- `escalatesForScope(mode, files)` (`scripts/vowen/lint.mts`) returns `false`
  for `staged`, so the pre-commit path can't escalate; unit-tested in
  `test/repo/unit/lint.test.mts` (keel-only - the tooling ships to the
  keel, its tests stay here).
- `scripts/vowen/check/precommit-steps-are-bounded.mts` (auto-discovered by
  `check --all`) reads `.git-hooks/vowen/pre-commit` and fails if it invokes
  lint, tests, type checks, builds, or coverage. Unit tests cover package-runner,
  direct Node, and comment cases in
  `test/repo/unit/check/precommit-steps-are-bounded.test.mts`.

## Why

Quality checks can take longer than a commit should wait. The pre-commit hook
keeps its synchronous work to security and signing checks. Explicit validation
and CI report lint and test results after the commit.
