# codex-no-write-guard

PreToolUse Bash hook that blocks launching the separate `codex` CLI with
code-change intent. It does not restrict the current Codex session from
editing files directly. Vowen-wide: only fires when `codex` appears in a
command, so it's a no-op in repos that don't invoke the CLI.

## Why

Dense perf-critical code (parser internals, native bindings) is sensitive
to subtle edits. Codex output is excellent for diagnosis and review but
tends to introduce micro-regressions when used to generate code changes.
The 5ms inline-asm-prefetch incident is the canonical example.

This guard is about launching a separate Codex CLI process. When it blocks,
ask the current Codex session to make the change directly; that does not need
a bypass phrase or a subagent.

## What it blocks

| Pattern                                                       | Block? |
| ------------------------------------------------------------- | ------ |
| `codex --write ...` / `codex -w ...`                          | yes    |
| `codex "implement X" ...` / `codex "add Y" ...` / etc.        | yes    |
| `codex "explain X"` / `codex "diagnose Y"` / `codex "review"` | no     |

## Bypass

Type this canonical phrase in a user message before the write action:

    Allow codex-write bypass

The grant is single use and applies to the current conversation's recent user
turns, following the shared Vowen bypass protocol. Use it only when the
separate CLI process is specifically needed.

## Wiring

The hook is included in the vowen hook bundle and short-circuits unless `codex`
appears in the command, so it costs ~nothing in repos that never invoke Codex.
