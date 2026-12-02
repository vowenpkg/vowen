# use-the-script-guard

Blocks a raw `node <file>` call when `package.json` already wraps that file in a
script, and names the `pnpm run <name>` to use instead.

## Why

The raw call usually works. That is the problem: it works while skipping
whatever the wrapper added - a preflight, an env pin, a receipt, an argument the
script bakes in - and the skip stays silent until the thing the wrapper existed
to prevent happens.

This was measured rather than theorized. One session ran
`node .vowen/scripts/lint.mts`, `node .vowen/scripts/format.mts` and
`node .vowen/scripts/check/*.mts` dozens of times while `pnpm run lint`,
`pnpm run format` and `pnpm run check` sat unused beside them.

## How it decides

The map is DERIVED from `package.json` by
[`_shared/script-inventory.mts`](../_shared/script-inventory.mts), never
hand-listed, so it cannot fall behind the scripts it speaks for. It keys on the
FILE a script runs, so every spelling of one path resolves to one wrapper.

It stays quiet in three cases, each of which matters more than the block:

- the command already routes through `pnpm`/`npm`/`yarn`
- no script owns the file:
  a one-off command has no wrapper to prefer - running it raw is the correct path
- the path is mentioned but not invoked (`rg -n .vowen/scripts/lint.mts docs/`)

Derivation refuses a script body that pipes or chains, because such a body does
more than run the file and redirecting a caller to it would change what they
asked for.

## Bypass

`Allow bare-package-script bypass` - for the case where the wrapper genuinely is not what
you want, such as debugging the script itself under a node flag the wrapper does
not pass.
