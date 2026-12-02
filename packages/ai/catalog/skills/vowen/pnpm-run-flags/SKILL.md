---
name: pnpm-run-flags
description: Use a matching :flag script before passing that flag to its base task.
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(pnpm run *:check), Bash(pnpm run check)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# Passing flags to package scripts

Use this skill when composing, documenting, or reviewing a package-script
invocation that passes flags through.

1. Write `pnpm run <script> <flag>` - the flag goes directly after the script
   name: `pnpm run npm:approve --yes`.
2. When `pnpm run <task>:<flag>` exists, use it instead of passing the matching
   `--<flag>` to `<task>`. Use `pnpm run check` as the check umbrella.
3. NEVER put a bare `--` between a script and its flags. The package manager
   forwards it to the script: with `parseArgs` the flags land in
   `values["--"]` and drop silently; with the vowen's `runMain` the run is
   refused outright.
4. The same rule holds in source strings, hook output, and docs that name a
   runnable command, not only in the live shell.
5. Enforcement: `.vowen/scripts/check/pnpm-run-flags-have-no-bare-dash.mts`
   and `use-package-json-scripts-guard` (wired into `pnpm run check`). Full rationale:
   [tooling.md](../../../../../../template/base/universal/docs/vowen/agents.md/tooling.md).
