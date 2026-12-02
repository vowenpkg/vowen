---
name: codifying-disciplines
description: Turn repo rules that live only in prose or memory into scripts, hooks, lint rules, or checks.
user-invocable: true
allowed-tools: Workflow, Task, Read, Grep, Glob, Write, AskUserQuestion, Bash(git status:*), Bash(git log:*), Bash(git diff:*), Bash(rg:*), Bash(grep:*), Bash(find:*), Bash(ls:*), Bash(cat:*), Bash(wc:*), Bash(head:*), Bash(tail:*), Bash(node .vowen/scripts/ai-codify/cli.mts:*), Bash(node .vowen/scripts/codify-rule.mts:*), Bash(node .vowen/scripts/codify-scan/inventory.mts:*), Bash(node scripts/repo/run-hook-tests.mts:*), Bash(node .vowen/scripts/check/:*), Bash(node scripts/repo/commit-sync/run.mts:*)
model: claude-opus-5
effort: high
context: fork
metadata:
  internal: true
---

# codifying-disciplines

Find the disciplines a repo _relies on but doesn't enforce_, and turn each into executable law. The premise: **agent memory is per-session and unreliable, and prose is read-when-convenient - neither enforces anything.** A rule only holds if a script, hook, or lint rule makes the wrong move fail (or at least nag) at the moment it happens. This skill scans for the gaps and codifies them.

Especially load-bearing for **builds and release steps**: "remember to rebuild the bundle before committing," "sync the template after editing it," "run the floor sync after a version bump" - anything a human or agent has to remember is a latent failure. Code is law.

## When to run

Run after a session surfaces a recurring discipline, when onboarding a repo, or whenever "we keep having to remember X" comes up. The **`uncodified-lesson-nudge`** Stop hook is the automatic trigger: when a `feedback`/`project` memory lands with an enforceable shape and no enforcer citation, it nudges you here - that nudge is the cue to run this skill on that memory (pass it as the `--memory` source in Phase 5). Codifying is the second half of _Compound lessons_: the memory captures the _why_; this skill makes the _what_ fail in code.

## Modes

- **Default (interactive)**: `AskUserQuestion` confirms scan scope and which proposed codifications to apply now vs. report-only.
- **Non-interactive**: `/codifying-disciplines non-interactive` (or `CODIFYING_DISCIPLINES_NONINTERACTIVE=1`, or absence of `AskUserQuestion` in the tool surface) scans all sources and produces a report with proposed codifications; applies nothing without confirmation. The four-flag programmatic-Claude lockdown strips `AskUserQuestion`, so headless runs default here automatically.

## What counts as an uncodified discipline

A behavior the repo depends on that has NO executable enforcer firing at the moment it's violated, gathered from six sources (CLAUDE.md rules with no enforcer, repeated review feedback, memory-dependent build/release steps, unchecked doc conventions, `@file` comment contracts, and auto-memory entries). Read [references/discipline-sources.md](references/discipline-sources.md) for the full source list before Phase 3 scopes the scan.

## Choosing the surface (the core decision)

The hard part isn't finding gaps - it's picking the RIGHT surface so the rule fires where the violation happens, with the least friction: lint rule, hook (`-guard` vs `-nudge`), check script, build-step automation, skill, or a CLAUDE.md + `agents.md` doc pairing, often in combination. Read [references/choosing-the-surface.md](references/choosing-the-surface.md) for the full decision steps before the Propose phase designs each codification.

## Tests are mandatory - a codification without a test is not done

Every codification this skill produces ships with thorough tests in the same change: both arms, every branch, the escape hatch, pass-through cases, and edge/adversarial inputs, with a per-surface test shape (lint rule, hook, check script, skill/command). Read [references/test-requirements.md](references/test-requirements.md) for the full coverage checklist before the Propose and Verify phases judge a `testDiff`.

## Per-surface checklist - the step that decides whether it takes effect

Each surface has one step that silently decides whether the codification runs
at all. Every line below comes from a codification that looked done and was not.

<details><summary><b>Hook, lint rule, and script checklists</b></summary>

**A hook**

- [ ] Registry bullet in `docs/vowen/agents.md/hook-registry.md`, or inline in
      `CLAUDE.md`. `new-hook-claude-md-guard` refuses the write without it.
- [ ] `void runHook(hook, import.meta.url)`, with the `void`. `dispatch-scan`
      matches that literal text, so a bare call is dropped from the dispatch
      table and never runs. `vowen/require-void-run-hook` catches it.
- [ ] `global: true` when the rule holds in ANY repo, then
      `node .vowen/scripts/sync/global-hooks.mts`. A global hook not named in
      `~/.claude/settings.json` never fires outside a vowen checkout.
- [ ] Tests import the CANONICAL `template/base/universal/...` path, or the mirror is
      materialized first. Editing canonical while testing the mirror passes
      silently.
- [ ] Materialize, then regenerate the dispatch table. The generated count
      rising by one is the proof it registered.

**A lint rule**

- [ ] `vowen/<name>/index.mts` plus its `package.json`.
- [ ] Registered in the plugin index AND enabled in `oxlintrc.json`.
- [ ] `node .vowen/scripts/build/oxlint-bundle.mts`. The bundle is generated and
      gitignored; without a rebuild oxlint reports `Rule not found in plugin`.
- [ ] `RuleTester` cases where the VALID list pins the narrowness - that list is
      what stops the rule being disabled later.

**A script**

- [ ] A `package.json` entry, so a guard can redirect to it by name.
- [ ] A `--check` mode that reports and exits non-zero without writing.
- [ ] Additive when it edits a file it does not own; never prune the
      unrecognized.

</details>

## Measure before writing the rule

Run the candidate pattern across the tree and read the hits before encoding it.
Mostly true positives means write it AND fix every existing hit in the same
pass, since a rule shipping with a backlog teaches everyone its findings are
normal. Mostly legitimate use means do not write it, and record the rejected
candidate with its number so nobody re-adds it.

Re-measure through the REAL entry point afterwards. An audit loop that walks
per-item where the rule groups items over-reports, which turns a true count of 5
into a chased 33.

## Process

### Phase 1: Validate environment

```bash
git status
git log --oneline -30
```

Read-only scan; warn about a dirty tree but continue.

### Phase 2: Inventory the enforcement surfaces

Build the ground-truth set the scanners compare against in one deterministic pass:

```bash
node .vowen/scripts/codify-scan/inventory.mts
```

It emits `{ hooks: { guards, reminders, installers }, lintRules: { socket, typescript }, checks, scripts, vowenDocs }` - the authoritative enforcement surface (it wraps `lib/enforcer-inventory.mts`, the same owner the code-is-law gate reads, so the directory conventions live in one place). Pass this JSON as the Workflow `args` so every scanner agent compares proposals against the same set rather than re-running `ls`/`grep` by hand.

- **Auto-memory dir (read-only, best-effort)**: resolve the Claude project memory dir for source #6, machine-local, outside the repo. Find it via `CLAUDE_PROJECT_DIR`'s sibling memory path, or `find "$HOME/.claude/projects" -type d -name memory 2>/dev/null` matching this repo's slug. Read `memory/*.md` + `MEMORY.md` as discovery input only. Never edit or delete them. If none is found (CI, fresh checkout, headless with no memory), skip source #6 silently; the repo-source scans always run.

### Phase 3: Determine scan scope

Interactive: `AskUserQuestion` (multiSelect) over the six sources above. Default: all. Non-interactive: all.

### Phase 4: Execute the scan (Workflow)

Run as a **`Workflow`** (sanctioned opt-in; pass the enabled-source list + the enforcement inventory as `args`):

1. **`phase('Scan')` - parallel scanners**, one `agent()` per enabled source (`agentType: 'Explore'`, read-only), each returning a `GAPS_SCHEMA`:
   `{ source, gaps: [{ discipline, evidence (file:line / commit / PR), blastRadius: build|security|correctness|style, currentSurface: prose|memory|comment|none, hasEnforcer: false }] }`.
2. **Barrier → dedup** by discipline text; merge gaps describing the same rule from different sources - a CLAUDE.md rule that's also repeated PR feedback is one gap, ranked higher.
3. **`phase('Propose')` - one `agent()` per deduped gap** that designs the codification: picks the surface per the _Choosing the surface_ decision steps above (and a COMBINATION where defense-in-depth fits), names the original incident (per _Compound lessons_), and emits a concrete diff / new-file skeleton PLUS the matching test. Schema: `{ discipline, surface, combination, rationale, incident, diff, testDiff, citation }`. `testDiff` is required: a codification with no test is incomplete; `combination` lists any companion surfaces (e.g. lint rule + CLAUDE.md line + edit-time hook).
4. **`phase('Verify')` - adversarial pass**: per proposal, a skeptic checks (a) an enforcer doesn't ALREADY exist (no duplicate `-guard`/`-nudge` overlap; no existing `vowen/<rule>`), (b) the surface choice is right per the decision steps (a Bash-action discipline shouldn't be a lint rule; a procedure shouldn't be a guard), (c) the diff is sound AND `testDiff` is THOROUGH per the _Tests_ section - both arms, every branch/shape, the bypass, pass-through, and a malformed/edge input; not a token single-case test. The skeptic actively tries to find an input the enforcer mishandles that the tests don't cover, and demands a case for it. Drop proposals that duplicate existing enforcement or whose tests aren't thorough.
5. **Synthesize** - a final `agent()` writes the report: ranked by blast radius (build/security first), each gap with its evidence, chosen surface, and ready-to-apply codification.

Return `{ report, gapCount, byBlastRadius, proposals }`.

### Phase 5: Apply or report

- **Interactive**: `AskUserQuestion` - which proposals to apply now. Route each applied proposal through the **`ai-codify` orchestrator** rather than hand-authoring - it pins model + effort to the surface (token-spend rule) and enforces the four-flag programmatic-Claude lockdown:
  - **Enforcer surfaces** (`hook-guard` / `hook-nudge` / `lint-rule` / `check`): `node .vowen/scripts/ai-codify/cli.mts --surface <surface> --discipline "<rule>" --incident "<generic case>" [--memory <path>] [--name <kebab>] --apply`. It authors the surface + its mandatory test on the tier-matched model (hook/lint → opus/high, check → sonnet/medium) and runs the surface's own verifier before returning.
  - **Documentation surface** (`agents-doc` - the terse CLAUDE.md bullet + `docs/{vowen,repo}/agents.md/<topic>.md` detail doc): pass `--surface agents-doc --memory <path>`; ai-codify shells out to `.vowen/scripts/codify-rule.mts`, which owns the 40KB CLAUDE.md budget + defer-to-docs split (never hand-edit CLAUDE.md for a rule bullet).
  - For a **combination** (defense-in-depth), run ai-codify once per surface.
    After ai-codify returns: RUN the test before committing. A codification whose test doesn't pass isn't done. A hook + a CLAUDE.md edit both trigger the **same-turn dogfood sync** in the vowen. Commit each codification (enforcer + test together) separately. Memory is read-only input. Never delete or edit it; it can keep describing the _why_ alongside the now-enforcing code.
- **Non-interactive**: save the report to `.claude/reports/codifying-disciplines-YYYY-MM-DD.md`, the untracked report location per the _Plan & report storage_ rule - never a committable `reports/` path (each proposal includes its `testDiff` + the exact `ai-codify` invocation that would apply it); apply nothing.

### Phase 6: Summary

Report gaps found, by blast radius; proposals applied vs. deferred; and any gap where the right surface is genuinely ambiguous (flag for a human call rather than guessing).

## Commit cadence

- Codify the highest-blast-radius gaps (build/release/security) first.
- Each codification is its own commit (`feat(hooks): …`, `fix(lint): …`, `feat(scripts): …`), and the enforcer + its test land in that SAME commit - never an enforcer without its test. Never bundle several unrelated enforcers in one commit.
- A new hook follows the full ceremony: CLAUDE.md (or hook-registry) citation BEFORE the index, a test, settings.json registration, and the dogfood sync.
- The report at `.claude/reports/` is never committed - the report location is untracked by the vowen `.gitignore`; it's a local reference for which gaps to codify, not an artifact.
