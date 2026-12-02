---
name: locking-down-agent-calls
description: Secure non-interactive Claude/SDK calls: pinned tools, prompts, permissions.
user-invocable: false
allowed-tools: Read, Grep, Glob
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# locking-down-agent-calls

**Rule:** every programmatic Claude callsite sets four flags. Skip any one and a future edit silently widens the surface.

## First: prefer the local helper - don't hand-roll the flags

```ts
// Import AI_PROFILE and spawnAiAgent from the local modules
// `.vowen/scripts/ai/profiles.mts` and `.vowen/scripts/ai/spawn.mts`.

const { exitCode, stdout } = await spawnAiAgent({
  ...AI_PROFILE.read, // or .edit / .create / .full
  prompt: '…',
  cwd: repoRoot,
  timeoutMs: 10 * 60 * 1000,
})
```

`AI_PROFILE` is a capability ladder, least → most capable - pick the narrowest tier that works:

- `.read` - scan / classify. Read/Grep/Glob/WebFetch/WebSearch. No Edit/Write/Bash.
- `.edit` - in-place edits only. Read/Edit/Grep/Glob. No Write/MultiEdit/Bash (can't create files).
- `.create` - edit AND create files. Adds Write/MultiEdit. Still no Bash.
- `.full` - `.create` + Bash allowlisted to git/pnpm/node.

Every tier also denies `Agent` (no sub-agent escape). Spread a tier and override per call (`tools`/`disallow` to tighten further, `model`, `addDirs`). The raw SDK/CLI recipes below are the underlying contract - reach for them only when you genuinely can't use the helper (e.g. a workflow-YAML `run:` step with no Node).

## The four flags

| Layer        | SDK option                  | CLI flag                    | What it does                                                                                    |
| ------------ | --------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------- |
| Definition   | `tools`                     | `--tools`                   | Base set the model is told about. Tools not listed are invisible. No `tool_use` block possible. |
| Auto-approve | `allowedTools`              | `--allowedTools`            | Step 4. Listed tools run without invoking `canUseTool`.                                         |
| Deny         | `disallowedTools`           | `--disallowedTools`         | Step 2. Wins even against `bypassPermissions`. Defense-in-depth.                                |
| Mode         | `permissionMode: 'dontAsk'` | `--permission-mode dontAsk` | Step 3. Unmatched tools denied without falling through to a missing `canUseTool`.               |

The official permission flow (1) hooks → (2) deny rules → (3) permission mode → (4) allow rules → (5) `canUseTool`. In `dontAsk` mode step 5 is skipped (denied). The doc states verbatim: _"`allowedTools` and `disallowedTools` ... control whether a tool call is approved, not whether the tool is available."_ Availability is `tools`.

## Recipes

Read [references/recipes.md](references/recipes.md) for the full read-only
(audit/classify/summarize) and Bash-enabled (`/updating`: pnpm + git + jq)
callsite recipes, SDK and CLI forms, before writing a new callsite.

## Never

- ❌ `permissionMode: 'default'` in headless contexts; falls through to a missing `canUseTool`. Behavior undefined.
- ❌ `permissionMode: 'bypassPermissions'` / `allowDangerouslySkipPermissions: true`.
- ❌ Omitting `tools`; SDK default is the full claude_code preset.
- ❌ `Agent` / `Task` permitted; sub-agents inherit modes and can escape per-subagent restrictions when the parent is `bypassPermissions`/`acceptEdits`/`auto`.

## Enforcement

The four-flag lockdown is enforced at edit time by `.claude/hooks/vowen/claude-lockdown-guard/`, which blocks a Write/Edit that introduces a `claude` CLI / `ClaudeSDKClient` spawn missing any of `tools` / `allowedTools` / `disallowedTools` / `permissionMode: 'dontAsk'`, or that sets `default` / `bypassPermissions`. The cost-routing twin `.vowen/scripts/check/ai-spawns-have-paired-effort.mts` (in `check --all`) fails when a programmatic AI spawn pins a model without pinning reasoning effort.

## Implementation examples

Read [references/implementation-examples.md](references/implementation-examples.md)
for the canonical reference implementation and its source-text guards, plus the
existing vowen callsites, before adding or auditing a callsite.
