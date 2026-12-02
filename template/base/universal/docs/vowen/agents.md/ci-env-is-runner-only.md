# ci-env-is-runner-only

`CI=true` is the Local-CI runner's flag, not a local install's. Never set it
inline on a package manager.

## The rule

- `CI=true` / `CI=1` belongs to `run-local-ci`, which sets it in the container
  environment. It is wired into every vowen member as the `ci:local` script.
- Never type an inline `CI=true pnpm install` (or `npm`/`yarn`). A local
  recovery is a plain `pnpm install`; a store re-link is `pnpm run relink`
  (`pnpm install --frozen-lockfile`), the explicit form of the frozen install
  `CI=true` triggers.

## The one exception

`broken-hook-detector` re-links a GUTTED `node_modules` with `CI=true` set on the
spawn, because that is what skips pnpm's no-TTY purge abort. It is not the
footgun: it is an internal spawn, not an agent-typed command, and it runs
precisely when `node_modules` is broken - the moment the guard itself cannot
load, so there is nothing to conflict with.

## Why

Under `virtualStoreType: global` (or legacy `enableGlobalVirtualStore`), the CI install path skips
materializing the local `node_modules` links. The `@vowen` scope then
comes up absent, and every `.mts` importing the lib throws
`ERR_MODULE_NOT_FOUND` - a broken checkout that reads as a code bug rather than
a mis-run install. Observed live during a reclone recovery that carried a stale
`CI=true` from a copied recipe.

## Enforcement

- `.claude/hooks/vowen/no-ci-env-install-guard/` blocks an inline truthy `CI=`
  on `pnpm`/`npm`/`yarn` at the tool call, before it runs.
- The judgment is pure in `ci-shape.mts`, unit-tested.
