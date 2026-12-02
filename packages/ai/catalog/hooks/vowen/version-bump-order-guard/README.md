# version-bump-order-guard

This hook keeps `package.json` and `CHANGELOG.md` in one version-bump commit. It also checks that a new version tag points to that commit.

The hook ignores read-only tag queries. Lint, formatting, coverage, dependency audits, and documentation checks run as follow-up work. They do not block the bump commit or release tag.

## Checks

- A version-bump commit includes `package.json` and `CHANGELOG.md`.
- A new version tag points to a version-bump commit.
- Read-only tag commands pass without release checks.

## Test

Run `pnpm test test/repo/integration/hooks/version-bump-order-guard.test.mts`.
