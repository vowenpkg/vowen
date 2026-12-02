# prefer-pnpm-over-npm-guard

**Type:** PreToolUse hook (GUARD - blocks). Vowen-scoped: outside a vowen repo
npm is often the right tool, and the `EBADDEVENGINES` failure this prevents is
a vowen `devEngines` condition.

## What it does

Blocks a Bash command that runs a mapped npm 12.1, Yarn, or Bun subcommand.
The message names the pnpm 12.6 command. A vowen repo's ambient npm can fail
its `devEngines` check. For example, use `pnpm view` for registry metadata.

Aliases map to canonical commands: `npm info` and `npm show` become
`pnpm view`, `npm run-script` becomes `pnpm run`, and `npm uninstall` becomes
`pnpm remove`. The map follows the commands exposed by pnpm 12.6; it does not
promise that every npm option works unchanged.

Only the subcommands in the explicit maps are redirected. Registry-account verbs
(`login`, `whoami`, `publish`, `access`, `token`, `stage`) stay with npm, because
they own their own npm authentication and publish lanes. Redirecting `view` is safe for the publish
receipt: that guard already counts `npm|pnpm view|info|show`.

`npx`, `pnx`, `bunx`, and `yarn dlx` remain with `no-pm-exec-guard`. They can
fetch unpinned code, so that guard suggests an installed dependency and a
package script or local binary. `aube` and `aubr` are allowed as package
manager commands; the script-wrapper guard recognizes both.

Detection tokenizes at command position via the shared `parseCommands`
parser, so prose that merely mentions npm - a commit message, a grep
pattern - stays ONE token and never false-matches; only a real invocation
tokenizes `npm` as its own command word. Fails open on parse/payload
errors, since a guard bug must not block every Bash call.
