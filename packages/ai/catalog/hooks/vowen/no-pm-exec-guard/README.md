# no-pm-exec-guard

PreToolUse(Bash) hook that blocks two banned run forms: `pnpm exec` / `npm exec`
/ `yarn exec`, and the fetch+execute forms `npx` / `pnx` / `pnpm dlx` /
`yarn dlx` / `bunx` / `bun x` / `npm|pnpm|yarn|bun create`.

## What it catches

A Bash command that invokes `<pm> exec <tool>` (`pm ∈ {pnpm, npm, yarn}`) or a
fetch+execute form - `npx`, `pnx`, `bunx`, `pnpm dlx`, `yarn dlx`, `bun x`, or
`npm|pnpm|yarn|bun create` - detected by AST-parsing the command
(`shell-command.mts/findInvocation`), so it matches across pipes / `&&` chains
/ leading env vars and never false-matches a substring.

## Why

**`<pm> exec`** runs an already-installed `node_modules/.bin` binary but wraps it
in the package manager's startup + (in this vowen) the Vowen Firewall
interception layer on every call - pure overhead. During the 2026-06-03 slowdown
investigation, bare `node_modules/.bin/tsgo` ran in 422ms vs the multi-second
`pnpm exec tsgo`. Run the bin directly (`node_modules/.bin/<tool>`) or via
`pnpm run <script>`.

**`npx` / `pnx` / `bunx` / `dlx` / `bun x`** FETCH + execute unpinned code - a
supply-chain risk. **`<pm> create <name>`** is the same hazard under a
scaffolding name: it resolves to fetching and running `create-<name>`, exactly
like `npx create-<name>`. The `vowen/no-npx-dlx` oxlint rule bans those
fetch-and-run spellings in committed source, but not `create` - an autofix
would need to know the real package is `create-<name>`, which the rule can't
infer from the literal alone, so `create` is caught only by this hook. A
Claude Bash invocation also runs before any lint either way, so this hook is
the run-time block for all of them. Add the dep and run it installed, or use
`pipx` / `node_modules/.bin`.

## Bypass

Type `Allow pm-exec bypass` in a recent turn.

## Exit codes

- `0` - pass (not Bash, no `<pm> exec`, or bypassed)
- `2` - block
- Fails open on any internal error.
