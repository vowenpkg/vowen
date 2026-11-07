# Agents & skills

This document defines skill naming, scope, and keel execution.
Use [writing-skills-well.md](writing-skills-well.md) when authoring skill instructions or reviewing their triggers and completion conditions.

## Naming & namespace

Keel skills live at `.claude/skills/vowen/<name>/SKILL.md`; keel commands at `.claude/commands/vowen/<name>.md`. Claude Code derives the namespace from the `keel/` directory, so both autocomplete as `keel:<name>`. Type `/vowen:` + Tab to browse the whole group. The `name:` frontmatter stays **bare** (`name: scanning-quality`, never `keel:scanning-quality`); the prefix is a display affordance, not part of the name. Invoke either `/<name>` or `/vowen:<name>`; both resolve. When one skill references another (in prose or a `Skill` call), use the bare name. Skill names use action-oriented phrases (`scanning-quality`, `looping-quality`, `fix`, `map`); a paired command shares the skill's name.

Keel agent roles are authored once in `.claude/agents/vowen/`. The
`scripts/vowen/gen/harness-adapters.mts` generator creates definitions where a
client can enforce the required controls. It reports unsupported role and rule
mappings. See [cross-tool agents](cross-tool-agents.md) for generated paths,
model routing, rule scope, and client limits.

## Operating map

[`skill-system.mts`](../../../scripts/vowen/lib/skill-system.mts) classifies every keel
skill and declares its handoffs. Select the path that matches the requested work.
The table does not require every task to pass through every phase:

These are task paths, not required agent spawns. Apply skills in the current loop when its model has the required capability. Use [delegation placement policy](delegating-execution.md) for separate agents. Preserve independent security review and explicit user model choices.

| State      | Path                                                                             |
| ---------- | -------------------------------------------------------------------------------- |
| Understand | `setup-repo` / `map` → `authoring-spec`                                          |
| Decide     | `authoring-spec` → `grilling-plan` → `decomposing-tickets`                       |
| Build      | `building-tdd` → `reviewing-code` → `pushing`                                    |
| Assess     | `scanning-quality` → `looping-quality`                                           |
| Secure     | `threat-modeling` → `scanning-vulns` → `triaging-findings` → `patching-findings` |
| Ship       | `agent-ci` → `opening-pr` / `pushing` → `fix`                                    |
| Propagate  | `cascading-commits` or narrow `syncing-keel`                                    |
| Maintain   | `updating` → `updating-security` → `cascading-commits`                           |
| Design     | `designing-interfaces` → build/review/performance/test companions                |

## Entry-point skills

- `/vowen:scanning-security`: AgentShield + zizmor audit
- `/vowen:scanning-quality`: quality assessment plus explicit maintenance/report mutations
- `/vowen:looping-quality`: loop driver over `scanning-quality` that scans, fixes, and re-scans until clean or 5 iterations (interactive; makes commits)

The **code-security loop** is four chained skills, each leg resumable (see [`security-stack.md`](security-stack.md) Layer 6 for the full contract):

- `/vowen:threat-modeling`: map the attack surface → `THREAT_MODEL.md` (interview / bootstrap / bootstrap-then-interview)
- `/vowen:scanning-vulns`: static vulnerability scan of an arbitrary target tree → `VULN-FINDINGS.json` (read-only; never drops a finding)
- `/vowen:triaging-findings`: N blind verifiers per finding → `TRIAGE.json` (verify, dedupe, exploitability re-rank, owner routing; read-only)
- `/vowen:patching-findings`: per true-positive, patch agent + blind reviewer → applied commits (mutating; `--dry-run` previews)

- Shared subskills in `.claude/skills/vowen/_shared/`
- **Handing off to another agent**: see [`agent-delegation.md`](agent-delegation.md) for when to reach for the `delegate` subagent (OpenCode → Fireworks/Synthetic), `Explore`, `Plan`, vs. driving the skill CLIs directly. The CLI-subprocess contract used by skills lives in [`multi-agent-backends.md`](../../../.claude/skills/vowen/_shared/multi-agent-backends.md).

## Skill scope: keel vs partial vs unique

Every skill under `.claude/skills/` falls into one of three tiers. Surface this distinction when adding a new skill so it lands in the right place:

- **Keel skill**: present in every keel repo, identical contract everywhere. Examples: `guarding-paths`, `scanning-quality`, `looping-quality`, `scanning-security`, `threat-modeling`, `scanning-vulns`, `triaging-findings`, `patching-findings`, `updating`, `locking-down-agent-calls`, `plugging-promise-race`. New keel skills land in `template/.claude/skills/vowen/<name>/` and cascade via `node scripts/repo/commit-cascade/run.mts --all --fix`. The whole `.claude/skills/vowen` tree is tracked as a directory in the sync manifest, so a new skill dir cascades with no manifest edit.
- **Partial skill**: present in the subset of repos that need it, identical contract within that subset. Examples: `driving-cursor-bugbot` (every repo with PR review), `updating-lockstep` (every repo with `lockstep.json`), `squashing-history` (repos with the squash workflow). Live in each adopting repo's `.claude/skills/<name>/`. When you change one, propagate to the others.
- **Unique skill**: one repo only, bespoke to that repo's domain. Examples: `updating-cdxgen` (sdxgen), `updating-yoga` (keel-btm), `release` (keel-registry). Never canonical-tracked; the host repo owns it end-to-end.

Audit the current classification with `node scripts/run-skill-keel.mts --list-skills`.

## Skills and commands are thin wrappers

A `SKILL.md` or `.claude/commands/**/*.md` file is a thin wrapper over a
backing script, not a place to inline substantial logic. Inline logic in a
markdown file is untested, unlinted, and not reusable outside that one
invocation; move it to a `scripts/**/*.mts` file and have the skill/command
invoke that script. `.claude/hooks/vowen/defer-to-script-nudge/`
(PreToolUse, non-blocking) fires when an edit to a skill or command file
leaves a fenced code block over 12 lines with no reference to a backing
`scripts/**.mts` file.

A NEW backing script is born meeting the new-script contract
(`docs/vowen/agents.md/self-describing-scripts.md`): it self-describes via
`runMain(main, SCRIPT_META)` (`--describe` / `-h`/`--help` answer before any
side effect), carries a mirror-named unit test, builds every path once in the
package's `paths.mts`, and is itself the enforcement: the skill markdown
stays a thin wrapper.

## `updating` umbrella + `updating-*` siblings

`updating` is the canonical keel umbrella that runs `pnpm run update` then discovers and runs every `updating-*` sibling skill the host repo registers. The umbrella is keel-shared; the siblings are per-repo (or partial: `updating-lockstep` lives in every repo with `lockstep.json`). To add a new repo-specific update step, drop a new `.claude/skills/updating-<domain>/SKILL.md` and the umbrella picks it up automatically. No edits to `updating` itself.

## Running skills across the keel

`scripts/repo/run-skill-keel.mts` (in the keel source repo) spawns one headless `claude --print` agent per keel repo, in parallel (concurrency 4 by default), with the four lockdown flags set per the _Programmatic Claude calls_ rule above. Per-skill profile table maps known skills to sensible tool/allow/disallow lists; override with `--tools` / `--allow` / `--disallow`. Per-repo logs land in `.cache/repo/keel-skill/<timestamp>-<skill>/<repo>.log`. Uses `Promise.allSettled` semantics; one repo's failure doesn't abort the rest.

```bash
# Run from inside the keel source repo:
pnpm run keel-skill updating                          # update every keel repo
pnpm run keel-skill scanning-quality --concurrency 2  # slower, more conservative
pnpm run keel-skill --list-skills                     # classify skills keel/partial/unique
```
