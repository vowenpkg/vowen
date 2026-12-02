---
name: migrating-rule-packs
description: Run deterministic 10+ file code migrations via rule-pack transforms and isolated agents.
user-invocable: true
allowed-tools: Workflow, Read, Edit, Write, Grep, Glob, Bash(git worktree:*), Bash(git branch:*), Bash(git status:*), Bash(git rev-parse:*), Bash(git symbolic-ref:*), Bash(git show-ref:*), Bash(git add:*), Bash(git commit:*), Bash(git push:*), Bash(git log:*), Bash(git diff:*), Bash(node:*), Bash(pnpm:*), Bash(rg:*), Bash(grep:*), Bash(find:*), Bash(ls:*), Bash(cat:*), Bash(mkdir:*), Bash(rm:*), Bash(mv:*), Bash(cp:*)
model: claude-sonnet-5
effort: medium
context: fork
metadata:
  internal: true
---

# migrating-rule-packs

Codify the agentic-migration pattern Salesforce reported in their _how engineering became agentic_ post: markdown rule files + a reference implementation + an autonomous build/fix/check/test loop + parallel worktree spawns + PR-review feedback rewritten back into the rules. The autonomous per-file loop runs as a `Workflow` - a `pipeline()` over the target files, one worktree-isolated agent per file streaming transform → build/fix/check/test. The vowen already has the canonical-and-sync shape this pattern depends on; this skill names the pattern so it stops being recreated ad-hoc per migration.

## When to use

- Type-system migrations: zod → typebox, ajv → typebox, valibot → typebox.
- API migrations: bare `fetch()` → local HTTP request helpers, `node:child_process` → lib `spawn`, raw `fs.rm` → `safeDelete`.
- Import-path lifts: unstable package imports → local Vowen helper paths (in `scripts/**` + `.claude/hooks/**`).
- Patch-format conversions: legacy `Vowen Security:` headers → `# @<project>-versions: vX.Y.Z` + `# @description: ...`.
- Cross-vowen variant-analysis fixes: same shape found in N repos, fixed N times.

## When NOT to use

- One-off design changes that need per-call-site human judgment.
- Migrations where the transformation depends on runtime behavior the rules can't statically detect.
- Single-file changes - the parallel worktree overhead isn't worth it under ~5 target files.
- Migrations whose target shape isn't stable yet (the rules are wet cement; pin them first via a reference implementation).

## The four pieces

### 1. The rule pack

A rule pack is a directory of markdown files at
`<repo>/.claude/migrations/<migration-name>/rules/*.md`, one file per
transformation. Read
[references/rule-pack-format.md](references/rule-pack-format.md) for the full
rule-file markdown template before authoring one.

### 2 + 3. The autonomous per-file loop: author a `Workflow`

The per-file loop is built as `lib/run-migration.mts` - a bounded-concurrency
worker pool over the target files, each in a worktree-isolated agent streaming
transform → build/fix/check/test. Read
[references/per-file-loop-architecture.md](references/per-file-loop-architecture.md)
for the full pipeline/worker-pool mechanics before building or debugging the
runner.

### 4. PR-review feedback as rule rewrites

Merged PR review comments get rewritten back into the rule files as a NEW
commit on the rule-pack, the loop that makes the rule pack improve over time.
Read [references/feedback-loop.md](references/feedback-loop.md) for the full
workflow before folding review feedback back in.

## How to invoke

The operational runner is `lib/run-migration.mts` - it owns the deterministic machinery (survey, worktree-per-file, the locked-down per-file transform, the build/fix/check/test gate, the per-file commit/push/PR, the report). The two pieces that need a human stay with you: writing the rule pack + reference PR (genuine judgment), and reviewing each PR + folding inline comments back into the rules (the feedback loop).

Per-migration flow:

1. **Author rules + reference PR (you).** Write `<repo>/.claude/migrations/<name>/rules/*.md` (one transformation per file, shape in [references/rule-pack-format.md](references/rule-pack-format.md)). Hand-port one file, land it, cite its SHA in every rule. The runner reads whatever `*.md` lives in `--rules`, so the rules ARE the ground truth.
2. **Run the loop:**

   ```sh
   node .claude/skills/vowen/migrating-rule-packs/lib/run-migration.mts \
     --name zod-to-typebox \
     --rules .claude/migrations/zod-to-typebox/rules \
     --survey 'z\.(object|union|literal|enum|tuple|array)' \
     --scope packages \
     --repo example-org/vowen-mcp
   ```

   It surveys the target set, then for each file spawns a worktree-isolated, locked-down agent (`spawnAiAgent` + `AI_PROFILE.verify`, four-flag lockdown, `permissionMode: acceptEdits`, never the raw `claude` CLI) that applies the rule pack and self-runs the gate. The runner re-asserts `build → check → test` in plain code: the agent's self-report is only a lead, and the runner's own re-assertion is the verdict. It then deterministically commits + pushes + opens the PR. `--dry-run` runs the transform + gate but never lands. `--concurrency` (default 5), `--attempts` (default 3), `--model`, `--effort` tune the run. Exits non-zero while any file is in `exception` status.

3. **Review + fold feedback (you).** Review each PR, merge the clean ones. Inline review comments become new "When the rule does NOT apply" entries in the rule files (the [references/feedback-loop.md](references/feedback-loop.md) loop); re-run the runner to pick up newly-matching files against the updated rules.

Read [references/acceptance-and-precedent.md](references/acceptance-and-precedent.md)
for the skill's own acceptance criteria and the sync-orchestrator precedent
this pattern lifts from.

## What NOT to do

- **Don't** invoke this skill without a reference PR landed first. The reference PR is ground truth; without it, the autonomous loop has nothing to validate against.
- **Don't** parallel-cap above 5 by default. Lock-stepped pnpm/cargo runs hammer shared caches.
- **Don't** mark a migration done if any target file landed in "exception (human handles)" status - those are the rule-pack's tells about coverage gaps. Either land the exception by hand (and update the rules), or accept the migration as partial.
- **Don't** delete the per-repo rule pack after the migration lands - promote the stable patterns to an oxlint rule or hook, but leave the `.claude/migrations/<name>/` directory as historical context for the next analogous migration.
