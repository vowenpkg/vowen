# Locking down Claude CLI / SDK spawns

Every workflow, skill, or script that invokes the `claude` CLI or the
`@anthropic-ai/claude-agent-sdk` directly must set four lockdown flags. A
spawn missing any one of them silently widens the surface a future edit can
exploit.

## The four flags

| Layer        | SDK option                  | CLI flag                    | What it does                                                                                       |
| ------------ | --------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| Definition   | `tools`                     | `--tools`                   | Base set the model is told about. Anything not listed is invisible - no `tool_use` block possible. |
| Auto-approve | `allowedTools`              | `--allowedTools`            | Listed tools run without invoking `canUseTool`.                                                    |
| Deny         | `disallowedTools`           | `--disallowedTools`         | Wins even against `bypassPermissions`. Defense in depth.                                           |
| Mode         | `permissionMode: 'dontAsk'` | `--permission-mode dontAsk` | Unmatched tools are denied outright instead of falling through to a missing `canUseTool`.          |

`permissionMode` must be `dontAsk`, `acceptEdits`, or `plan` - never
`default` (falls through to a missing `canUseTool`, undefined behavior) and
never `bypassPermissions` (skips every check).

## Use the local agent-spawn helper

For Node scripts and hooks, use the local `spawnAiAgent` implementation in
`.vowen/scripts/ai-lint-fix/runtime.mts`. It accepts explicit model, effort,
prompt, working directory, environment, and timeout values. Its local
`AI_PROFILE` currently defines the `edit` profile. Do not assume other
profiles exist. This import example is from a caller in
`.vowen/scripts/ai-lint-fix/`.

```ts
import { AI_PROFILE, spawnAiAgent } from './runtime.mts'

const { exitCode, stdout } = await spawnAiAgent({
  ...AI_PROFILE.edit,
  model: 'claude-haiku-4-5',
  effort: 'low',
  prompt: '…',
  cwd: repoRoot,
  env: {},
  timeoutMs: 10 * 60 * 1000,
})
```

The local `edit` profile allows `Edit`, `Glob`, `Grep`, and `Read`. It denies
`Agent`, `Bash`, `WebFetch`, `WebSearch`, and `Write`. The local implementation
does not define `read`, `create`, or `full` profiles.

## Why

A tool not in `tools` cannot be requested at all - that is the strongest
guarantee. `allowedTools` / `disallowedTools` only shape which requests get
auto-approved or auto-denied; they say nothing about availability.
`permissionMode: 'default'` leaves the fifth step of the permission chain
(`canUseTool`) to decide, and a headless call typically has none wired up,
so the outcome is undefined rather than denied. Reserving `bypassPermissions`
skips every check, which defeats the point of a lockdown entirely.

## Enforcement

`.claude/hooks/vowen/claude-lockdown-guard/` (PreToolUse, Edit/Write) blocks
introducing a `claude` CLI spawn or `ClaudeSDKClient` call that omits any of
`tools` / `allowedTools` / `disallowedTools` / `permissionMode: 'dontAsk'`,
or that sets `permissionMode` to `default` / `bypassPermissions`. The
cost-routing twin `.vowen/scripts/check/ai-spawns-have-paired-effort.mts`
(in `check --all`) fails when a programmatic AI spawn pins a model without
pinning its reasoning effort.

The full recipe set (read-only agent, Bash-capable agent, workflow-YAML
form) lives in `.claude/skills/vowen/locking-down-agent-calls/SKILL.md`.
