# Never fork keel-canonical files locally

Keel-canonical files (anything tracked by `scripts/repo/commit-cascade/manifest.mts`) MUST be edited in `template/...` and cascaded out. Never branched locally in a downstream keel repo.

## Canonical surfaces

These directories and files cascade keel-wide. They are **not** repo-local:

- `.config/vowen/oxlint-plugin/`: plugin index + rules
- `.git-hooks/`: commit-msg / pre-commit / pre-push entry shims + .mts helpers (git invokes the shims when `core.hooksPath` is set to this directory; wired by `scripts/vowen/install-git-hooks.mts` at `pnpm install` time)
- `.claude/hooks/`: PreToolUse / PostToolUse hooks
- `.claude/skills/vowen/_shared/`: shared skill helpers
- `CLAUDE.md` keel block (between the `<keel-canonical>` markers)
- `docs/vowen/agents.md/`: keel-canonical CLAUDE.md offshoot references (applies to every socket-\* repo)
- `docs/vowen/agents.md/`: docs about the keel cascade mechanism itself - this file lives here
- Downstream repos may add their own `docs/<repo>/agents.md/` subdirectory for repo-specific docs. Those are NOT keel-canonical.
- Anything else listed in the sync manifest

If unsure, check `scripts/repo/commit-cascade/manifest.mts`. Tracked = canonical.

## How to apply

If a downstream repo needs a behavior change in one of these files:

1. Edit the file in `template/...`.
2. Commit the template change.
3. Run `node scripts/repo/commit-cascade/run.mts --target <downstream-repo> --fix` to cascade.

Do NOT edit the local copy in the downstream repo and rely on cascades to "preserve" your edits via `git checkout HEAD --` workarounds. That creates drift the sync mechanism then has to dance around, blocking other improvements from reaching that file in that repo.

## Spotting drift to lift

If you spot a useful predicate / helper / test / behavior in a keel-canonical file in a downstream repo that is **not** in the template, that is a bug. Lift it up first, then re-cascade.

The fix is mechanical:

1. Diff the downstream version vs the template version.
2. Identify the additions (if there are any subtractions, those are also drift; usually they need to be added back to the downstream repo via a cascade).
3. Add the additions to the template.
4. Commit + push the template.
5. Re-cascade the downstream repo (overwrites its local copy with the now-superset canonical version).

## Why this matters

Local forks turn into "drift to preserve" hacks. Every cascade subagent has to be told to skip the locally-forked file, which makes the cascade fragile. Worse, those forks block keel-wide improvements from reaching the forked repo: when the template's version of the file gets a real upgrade (e.g. a new fix predicate, a new exception case), the downstream repo's local copy never gets it.

The keel's value is the shared canon. Branching locally splits the canon and erodes the value.

## Trust the keel (don't verify in downstream)

Companion behavior to the no-fork rule: **don't read, grep, or debug keel-canonical files in a downstream repo to verify what they contain or how they behave**.

- **DO NOT** grep a downstream repo's copy of `.config/vowen/oxlint-plugin/`, `.claude/hooks/vowen/`, `.git-hooks/`, `docs/vowen/agents.md/`, or the `CLAUDE.md` keel block to check what's in it. Read from `template/...` instead.
- **DO NOT** debug the behavior of a cascaded hook by reading its downstream copy. The cascade overwrites those files; their content is the keel's content. Read upstream.
- **DO** treat any divergence as the downstream being stale. The keel is the oracle.

This matters because:

1. The downstream copy may already be a few cascade-steps behind the keel. Reading it gives stale information.
2. A "verify the bypass landed" loop in downstream is double work - once to read the file, once to act on it - when the keel already has the answer.
3. Per-session re-derivation of "what does this canonical file do?" burns tokens for zero net learning vs. just trusting that the keel + the cascade are correct.

When the user says "the keel has X," X is true. Act on it without verification.

If a cascaded file genuinely seems wrong, the fix lives in `template/...`, never in the downstream copy. Open the template file in the keel source repo, read it there, edit it there, cascade.

## Cascade-first triage

When a member repo errors that a canonical artifact is "not found" / "missing" / "unregistered", check the keel template FIRST. Note: a canonical artifact can be a `keel/*` lint rule, a hook, a `_shared/` lib, or a check. If the artifact is there, the member's cascade is incomplete, so re-cascade that member:

```bash
node scripts/repo/commit-cascade/run.mts --target <repo> --fix
```

Never debug or hand-patch the member's copy of code that's byte-copied from the keel. The `cascade-first-triage-nudge` hook nudges this when the failure shape looks like a missing canonical artifact.

## Composite-file exception: CLAUDE.md is part-canonical, part-repo

**Don't apply the no-fork or trust-the-keel rules blindly to `CLAUDE.md`.** It's a composite file:

```text
# CLAUDE.md
  ← preamble (repo-owned: header + the doc-shape blurb)
<!-- <keel-canonical> -->
  ← canonical block (keel-owned: byte-identical across the keel)
<!-- </keel-canonical> -->
## 🏗️ Project-Specific
  ← postamble (repo-owned: architecture, commands, domain rules)
```

- The **canonical block** between the `<keel-canonical>` markers IS keel-canonical. Apply the no-fork rule + the trust-the-keel rule there. Edit only in `template/base/universal/CLAUDE.md` and cascade.
- The **preamble** (file header, keel/repo split blurb) and the **postamble** (`🏗️ Project-Specific` section after the END marker) are **repo-owned**. You CAN and SHOULD edit them in a downstream repo.

### When to trim preamble + postamble

CLAUDE.md is whole-file capped at 40 KB (enforced by `claude-md-size-guard`). The canonical block grows over time as the keel adds rules. When the canonical block grows, the cascade pushes that growth to every downstream repo, eating headroom in each repo's combined CLAUDE.md.

When a downstream repo's combined CLAUDE.md size approaches (or exceeds) 40 KB, trim **the repo-owned sections**, not the canonical block:

1. **Postamble first** - move detail to `docs/repo/agents.md/<topic>.md`. The CLAUDE.md `🏗️ Project-Specific` section should keep the headline invariants + a one-line reference to the docs file, not the full detail.
2. **Preamble next** - if it's grown to multi-paragraph prose explaining the keel/repo split, compact to a one-paragraph summary. The canonical block speaks for itself; the preamble doesn't need to.
3. **Never trim the canonical block in a downstream repo.** That's a keel-fork; the cascade will revert it next run, or worse, the cascade-splice mechanism will refuse to apply.

### Why trimming the repo-owned parts is not a fork

A "fork" creates **divergence between the downstream's canonical copy and the keel's version of the same canonical content**. Trimming a downstream's `🏗️ Project-Specific` section doesn't fork anything - that content NEVER existed in the keel template's canonical block. Each repo's postamble is unique to that repo.

The cascade's `extractKeelBlock` + `spliceKeelBlock` only touches the content between the `<keel-canonical>` markers. Preamble + postamble pass through untouched. So a postamble trim is a local edit to local content, not a divergence from the shared canon.

### What the cascade does and doesn't replace

| Section                                | Cascade behavior                                    |
| -------------------------------------- | --------------------------------------------------- |
| Preamble (before `<keel-canonical>`)  | Passes through untouched                            |
| Canonical block                        | Replaced with keel template's canonical block |
| Postamble (after `</keel-canonical>`) | Passes through untouched                            |

So if the cascade pushes a downstream CLAUDE.md back over 40 KB, the fix is to trim the downstream's preamble or postamble - never the canonical block. The cascade preserves what you've trimmed there.

## Enforcement

- `.claude/hooks/vowen/cascade-first-triage-nudge/` - nudges toward re-cascading a member instead of hand-patching a "missing" canonical artifact.
- `.claude/hooks/vowen/no-vowen-fork-guard/` - blocks a local edit to a keel-canonical file outside `template/...`.
- `.git-hooks/vowen/pre-commit.mts` (`scanCanonicalForkPaths`) - the commit-time twin: catches a canonical path staged by a process the PreToolUse guard couldn't see, since a background Workflow `agent()` subagent's Bash reaches the guard under the parent transcript and so it can't attribute or block. A legitimate cascade commit uses `--no-verify` and never reaches this gate, so any staged canonical path that does is provably a fork.
- `.claude/hooks/vowen/no-repo-scope-in-vowen-config-guard/` - blocks a one-repo path-scope glob added into a keel-canonical config.
- `scripts/repo/commit-cascade/fixers/mirror-mode.mts` - the fixer that re-applies the canonical byte-copy on cascade.
