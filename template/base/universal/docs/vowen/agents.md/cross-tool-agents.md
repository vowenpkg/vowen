# Cross-tool agents: instructions, skills, memory, detection

The keel's automation is authored for **Claude Code**, but Codex, OpenCode,
and Kimi Code CLI read some of the same surfaces. This doc records what ports
across tools, what doesn't, and the code that makes the keel agent- +
platform-aware.

## The surfaces, by portability

| Surface                    | Claude Code                         | Codex CLI                     | OpenCode                                          | Kimi Code CLI                        | Ports?                                              |
| -------------------------- | ----------------------------------- | ----------------------------- | ------------------------------------------------- | ------------------------------------ | --------------------------------------------------- |
| **Instructions**           | `CLAUDE.md` imports `AGENTS.md`     | `AGENTS.md`                   | `AGENTS.md`                                       | none (user config only)              | yes for Claude, Codex, and OpenCode through `AGENTS.md` |
| **Skills**                 | `.claude/skills/<name>/SKILL.md`    | `.agents/skills/` (one level) | `.claude/skills/` + `.agents/skills/` (one level) | none                                 | yes for Codex/OpenCode via `.agents/skills/` mirror |
| **Commands**               | `.claude/commands/`                 | Codex slash-commands          | OpenCode commands                                 | none                                 | no (per-tool format)                                |
| **Hooks**                  | `.claude/hooks/` (stdin JSON)       | Codex Hooks                   | OpenCode plugins (event callbacks)                | none                                 | no (per-tool mechanism)                             |
| **MCP servers**            | `.mcp.json`                         | `.codex/config.toml`          | `opencode.json`                                   | not generated (CLI is not routed to) | yes, generated from `.mcp.json`                     |
| **Permissions**            | `.claude/settings.json`             | Codex config                  | OpenCode config                                   | `~/.kimi-code/config.toml`           | no (per-tool config)                                |
| **Memory** (agent-written) | `~/.claude/projects/<slug>/memory/` | none                          | none                                              | none                                 | n/a (only Claude has it)                            |

## Instructions - `AGENTS.md` is authoritative

`AGENTS.md` is the shared instruction source. Claude Code reads `CLAUDE.md`,
which imports `AGENTS.md`. Codex and OpenCode read `AGENTS.md` directly.

Claude-only rule files under `.claude/rules/` are not part of Codex or
OpenCode's automatic instruction discovery. The keel generates explicit
client mappings for those rules; see [Agent definitions and rule adapters](#agent-definitions-and-rule-adapters).

## Skills - the `.agents/skills/` flat mirror

Codex + OpenCode discover skills **one level deep** (`<root>/<name>/SKILL.md`), so
the keel's segmented `.claude/skills/{keel,repo}/<name>/` is invisible to them.
`scripts/vowen/gen/agents-skills-mirror.mts` generates a flat mirror at
`.agents/skills/<tier>-<name>/` (e.g. `keel-codifying-disciplines`) with the
frontmatter `name:` rewritten to match the dir. OpenCode validates name === dir,
so the mirror is a generated COPY rather than a symlink. Claude keeps reading
`.claude/skills/`; Codex + OpenCode read the mirror. The mirror is generated and
git-untracked. `scripts/vowen/prepare.mts` regenerates it with
`scripts/vowen/gen/agents-skills-mirror.mts`. Run that generator with `--check`
to check the mirror against its source.

**Tool-restriction caveat:** Claude's per-skill `allowed-tools` does not port.
Codex/OpenCode gate tools at the agent/config level, not per-skill, so a mirrored
skill runs with whatever the Codex/OpenCode session allows. Mirroring all skills
is the chosen policy; tool-gating is the operator's agent config.

## Agent definitions and rule adapters

Author each role once under `.claude/agents/vowen/`. Run
`scripts/vowen/gen/harness-adapters.mts` to create client definitions. The
generator reads model choices from `scripts/vowen/ai/agent-offload.mts` and
`model-choices.mts`. It does not maintain a second model list.

| Client | Generated review role | Model source | Controls and limits |
| --- | --- | --- | --- |
| Codex | No active role. The generator keeps a `pr-review` candidate for validation. | `claude-sonnet-5` maps through `equivalentModel` to the OpenAI `code` role | Candidate settings disable shell, apps, plugins, memory, permission requests, and bundled skills. Parent MCP configuration is inherited and cannot be overridden by the agent. A verified launcher must enforce read-only or absent MCP before the generator can emit the role. |
| OpenCode | `.opencode/agents/keel-code-reviewer.md` | The selected model from the existing OpenCode route | Uses `mode: subagent`; denies shell, edit, write, LSP, web fetch, task delegation, and MCP tools. Read tools are allowed. |

Generated names begin with `keel-`. A content receipt in `.codex/` and
`.opencode/` tracks only generated files. The generator reports collisions and
does not replace host-authored definitions. OpenCode rule entries are exact
paths in `opencode.json`; existing instructions and other configuration fields
remain intact.

The generator maps unscoped Claude rules to exact OpenCode instruction paths.
It embeds those rules only in the withheld Codex review candidate. Generic
Codex sessions receive `AGENTS.md`; they do not load its linked docs or Claude
rules automatically. A Claude rule with `paths` metadata has no automatic
equivalent here. The candidate lists those rules for task-specific reading.
The generator reports every scoped mapping without an exact equivalent. It
does not create `.opencode/rules/` or infer file scope from instruction globs.

The initial adapter covers review roles only. `code-reviewer` maps to OpenCode.
The keel route assigns `pr-review` to Codex, but generation withholds that
definition until a verified launcher controls inherited MCP tools.
`security-reviewer` stays on Claude because its route has no cross-client
mapping. Other agents, including `pr-feedback`, `fix`, and `refactor-cleaner`,
remain unchanged until their controls are reviewed. Generating a definition
does not authorize spawning it.

The available CLIs were checked with Codex CLI 0.164.0 and OpenCode 2.1.4.
OpenCode 2.1.4 does not provide an `agent list` subcommand, so generated agent
files are validated against the documented config shape and unit fixtures.
Codex uses project TOML definitions under `.codex/agents/`; it does not load
Claude tool syntax from the source files.

## Memory - only Claude self-writes it

Claude Code maintains an **agent-written** memory store at
`~/.claude/projects/<cwd-slug>/memory/*.md` (plus a `MEMORY.md` index), discovered
by the `memory-discovery-nudge` hook and promoted into rules by
`codifying-disciplines` / `codify-rule.mts`. **Codex and OpenCode have no
self-written memory**: each session starts fresh from the human-authored
`AGENTS.md`. So the **shared, cross-tool "memory" is the committed AGENTS.md**
(via the CLAUDE.md symlink). When a durable Claude memory is worth sharing across
tools, codify it into CLAUDE.md and every tool sees it through AGENTS.md.

## Kimi Code CLI - not a routed target

The keel does not route to Kimi Code CLI, so it generates nothing for it. Kimi
has no project-level instructions file and reads user-owned config from
`~/.kimi-code/config.toml`, which stays the operator's to manage.

## Coordination identity and mailbox

Coordination actor IDs derive from the harness name and session ID. The CLI can
read native session IDs, including `CODEX_SESSION_ID` before `CODEX_THREAD_ID`.
MCP calls must pass both `harness` and `sessionId` on every mutation and mailbox
call. A long-lived MCP server's environment identifies the server, not the
caller. Calls without identity can only use read-only claim queries. Repository
paths and MCP sockets do not identify a caller.

The MCP tools and `coordination:claim` CLI share path claims. Each session
checks in with `agent_inbox` or `coordination:mail inbox`; the output lists
observed session actor IDs. Send a message to that ID, then the recipient reads
and acknowledges it. The mailbox stores bounded messages under
`~/.vowen/_keel`, scoped to the repository. Messages expire after 24
hours. Message text is untrusted and does not grant approval, authority, or
ownership.

The MCP projections the keel does generate are Codex's `.codex/config.toml` and
OpenCode's `opencode.json`, both from the one committed `.mcp.json` authority.
Add a Kimi projection back only alongside routing that uses it: a generated file
no dispatch reads is drift with a build step attached.

## Detection + paths - `@fleet/lib/ai/agent-context`

Hooks receive **no agent id in their stdin payload**; the running agent is
identified by the **environment** it injects. Two helpers:

- **`detectAgent()`** reports which agent is invoking this process. It reads
  `AI_AGENT` (Claude Code sets `AI_AGENT=claude-code_<ver>_agent`) and falls back
  to `CLAUDECODE` / `CODEX_*` / `OPENCODE`. It returns `{ agent, raw }`, or
  `undefined` in a plain shell / CI. A `.claude/hooks/` script is Claude-invoked,
  so this helper is most useful for scripts/skills that branch on the active
  agent or on delegation.
- **`agentPaths(agent, { cwd })`** returns the config dir (plus the memory dir,
  claude-only) an agent uses on **this OS**. It builds on `getHome()` (HOME, then
  USERPROFILE) and `getXdgConfigHome()` so a Windows path differs from mac/linux
  correctly. Per agent: claude uses `~/.claude`; codex uses `$CODEX_HOME` or
  `~/.codex`; opencode uses XDG `~/.config/opencode` (Windows `%APPDATA%`,
  best-effort); gemini uses `~/.gemini`.

It complements `discoverAiAgents()` (which agents are INSTALLED): agent-context
answers which one is DRIVING and where it lives. Import from
`@fleet/lib-stable/ai/agent-context` once a lib version carrying it is
published and the `-stable` pin is bumped. It is unpublished as of authoring, so
the keel hooks wire to it after that publish.
