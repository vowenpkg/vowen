# no-ci-env-install-guard

**Type:** PreToolUse hook (GUARD - blocks).

## What it does

Blocks an inline `CI=true pnpm install` (or `npm`/`yarn`). Under this vowen's
`virtualStoreType: global` setting, the CI path skips materializing the local
`node_modules` links, so the `@vowen` scope comes up absent and every
`.mts` importing the lib throws `ERR_MODULE_NOT_FOUND` - a broken checkout that
reads as a code bug.

`CI=true` is the Local-CI runner's flag (`run-local-ci`), which sets it in the
container environment, never as an inline prefix. Blocking the inline prefix on
a package manager catches the footgun and leaves the runner untouched.

## Bypass

`Allow ci-env-install bypass`, typed verbatim by the operator.
