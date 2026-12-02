# Pre-commit time gate

The pre-commit hook runs fast security checks only. Target 2.5 seconds or less;
this is a target, not a measured duration. It must not run lint, tests, type
checks, builds, or coverage. The post-commit hook starts scoped formatting and
lint fixes in the background. Tests and full validation remain explicit commands
and CI jobs.

## The rule

- **Keep security checks synchronous.** The hook checks the staged index for
  secrets, signing configuration, destructive deletions, and worktree scope.
  These checks block unsafe commits.
- **Keep quality work after the commit.** Lint and tests can start toolchains,
  workers, and package-manager services. Run them through explicit validation
  commands or CI, where their result is reported as a quality verdict. The
  background worker fixes only the files changed by the new commit in an
  isolated worktree. It never broadens a config change to the entire repository.

## Background results

Run `node .git-hooks/_shared/followup/run.mts status` to inspect jobs. Logs live
under the Git directory in `quality-followup/<commit>/worker.log`. A clean
checkout still at the source commit receives the follow-up automatically.
Otherwise, the result stays on its reported helper branch for review and
cherry-picking. The worker does not push.

Failures retain the helper worktree for repair. Rerun the failed tool there and
commit the fix with a `Quality-Followup-For: <source commit>` trailer. This trailer
prevents another background pass. Follow-up commits still run security and
signing checks. An unfixable lint error is a failed job, never a passing check.

## Enforcement

- `escalatesForScope(mode, files)` (`.vowen/scripts/lint.mts`) returns `false`
  for `staged`, so the pre-commit path can't escalate; unit-tested in
  `test/repo/unit/lint.test.mts` (vowen-only - the tooling ships to the
  vowen, its tests stay here).
- `.vowen/scripts/check/precommit-steps-are-bounded.mts` (auto-discovered by
  `check --all`) reads `.git-hooks/vowen/pre-commit` and fails if it invokes
  lint, tests, type checks, builds, or coverage. Unit tests cover package-runner,
  direct Node, and comment cases in
  `test/repo/unit/check/precommit-steps-are-bounded.test.mts`.

## Why

Quality checks can take longer than a commit should wait. The pre-commit hook
keeps its synchronous work to security and signing checks. Explicit validation
and CI report lint and test results after the commit.
