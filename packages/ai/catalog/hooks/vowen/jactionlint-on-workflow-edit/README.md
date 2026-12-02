# jactionlint-on-workflow-edit

PostToolUse Edit/Write hook that runs pinned `jactionlint` and `zizmor` against an edited workflow file. It reports findings and does not block.

## CI check

CI installs `jactionlint` with `pnpm run setup:jactionlint` and checks workflows with `pnpm run lint:actions`. Missing tools and findings fail the CI check.

## Local hook

The hook uses the same pinned installation. It skips a scanner when that scanner is not installed. Run `pnpm run setup:jactionlint` to install `jactionlint`.
