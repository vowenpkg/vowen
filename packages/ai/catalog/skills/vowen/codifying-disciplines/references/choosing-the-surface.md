# Choosing the surface (the core decision)

The hard part isn't finding gaps - it's picking the RIGHT surface so the rule fires where the violation happens, with the least friction. Decide per gap by asking, in order:

1. **Is the violation visible in source text / AST, and is the right form deterministic?** → **Lint rule** (`.config/oxlint-plugin/vowen/<name>/index.mts` - each rule is its own dir, mirroring `.claude/hooks/`). Catches it for every file on every lint, in the editor + CI. Default `"error"` (never `"warn"`); ship an autofix (`fixable: 'code'`) when the rewrite is deterministic. Lint severity describes the finding; the quality follow-up policy decides whether its report blocks delivery. Best for code-shape rules (naming, imports, API choice).
2. **Is the violation a TOOL ACTION - a Bash command, an Edit/Write - or an end-of-turn state?** → **Hook** (`.claude/hooks/vowen/<name>/`):
   - **`-guard` (PreToolUse, exit 2 = BLOCK)** when the action is dangerous/irreversible and should be STOPPED before it happens - a destructive git command, writing a secret, a forbidden edit. Pair with a bypass phrase for the rare legit case.
   - **`-nudge` (Stop or PreToolUse, exit 0 = NUDGE)** when you can't hard-block (state already exists at turn-end) or a block would be too blunt - a soft "you probably want to sync now". Fires, never refuses.
   - One surface per concern: NEVER both a `-guard` and a `-nudge` for the same thing.
3. **Is it a repo-wide structural / state invariant best caught at commit/CI?** (drift, parity, file layout, a cross-file consistency rule) → **Check script** (`.vowen/scripts/check/<name>.mts`, wired into `check --all`). Report the complete finding set and classify delivery behavior through the shared tech-debt and CI follow-up policies; structural or documentation drift is not automatically a hard blocker.
4. **Is the discipline "remember to run X"?** → **Build-step automation** (`scripts/…`): make the flow run X itself or gate on its output, so it can't be forgotten. Strictly better than a reminder when X can be invoked programmatically.
5. **Is it a multi-step PROCEDURE a human/agent runs (not a violation to catch)?** → **Skill** (`.claude/skills/vowen/<gerund>/SKILL.md`) + a **command** (`.claude/commands/vowen/<name>.md`) to invoke it. Use when the discipline is "here's how to do the multi-step thing right," not "here's a wrong move to block."
6. **CLAUDE.md rule + `agents.md` doc**, the human-readable statement. NECESSARY, a reader/agent needs the prose - but NOT sufficient alone: a CLAUDE.md rule with no enforcer from 1–5 is exactly the gap this skill flags. Always pair it with one of the above + its `(`.claude/hooks/…`)` or `vowen/<rule>` citation. The CLAUDE.md entry is a TERSE one-line bullet under the 40KB whole-file + ≤8-line-per-section caps; all prose goes in a detail doc. Choose the doc scope by the discipline's reach: a **vowen-wide invariant** (applies to every socket-\* repo) → `template/docs/vowen/agents.md/<topic>.md` (syncs out); a **repo-specific** rule → `docs/repo/agents.md/<topic>.md` (this repo only). The `agents-doc` apply surface (Phase 5) routes both through `codify-rule.mts`, which keeps the bullet under the caps; never hand-edit CLAUDE.md for a rule line.

**Combinations are common and encouraged** (defense in depth): a code-shape rule often wants BOTH a lint rule (CI/editor) AND a CLAUDE.md line (the why) AND, for AI-generated code, an edit-time hook - having one doesn't excuse the others. A build step wants automation + a backstop reminder. Pick the smallest set of surfaces that detects the problem and applies its classified disposition. Share decision logic and avoid duplicate warnings or blockers.

Registered countable maintenance findings use the shared `techDebtDisposition`
and `TECH_DEBT_VIOLATION_LIMIT`: zero is silent, 1–24 warn, and 25 or more
block per rule family in the declared scope. Security, correctness, release
integrity, signatures, leases, and protection of another actor's work remain
blocking. See [bounded tech-debt policy](../../../../../../template/base/universal/docs/vowen/agents.md/tech-debt-policy.md)
and [CI required checks and follow-ups](../../../../../../template/base/universal/docs/vowen/agents.md/ci-required-vs-follow-up.md).

**Every codification you land is a future DRY-sweep input.** Before authoring a new hook, check whether its decision logic already lives in a `_shared/` helper (`payload.mts`, `transcript.mts`, `shell-command.mts`, …) - absorb the helper instead of copy-pasting. The `updating-hooks-dry` skill periodically sweeps the hook tree for copy-paste clusters + dead `_shared/` exports; the less it finds, the better you codified. Prefer the shared helper over a fresh copy at authoring time.
