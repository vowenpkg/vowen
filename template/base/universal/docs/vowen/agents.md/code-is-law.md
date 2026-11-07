# Code is law

The CLAUDE.md `### Code is law` section is the headline: docs alone don't enforce. A discipline the repo depends on holds only when an executable enforcer makes the wrong move fail (or at least nag) at the moment it happens. This file is the umbrella that ties the per-layer rules together. It does not replace them.

## The principle

Agent memory is per-session and unreliable. Prose is read when convenient. Neither enforces anything. A rule enforces nothing until it is **codified**, and codified has a shape: an `.mts` enforcer that fires on the violation, plus a sibling `*.test.mts` that proves it fires. Both halves count. An enforcer with no test asserts a behavior nobody measured, and it is the half that rots first, because a refactor that stops it firing looks exactly like a refactor that changed nothing. Every enforced discipline should be expressed across **all applicable** defense-in-depth layers, not only the cheapest one. The layers, and what each buys you:

- **Documented**: a skill (`.claude/skills/vowen/<gerund>/SKILL.md`, the canonical multi-step write-up) or a CLAUDE.md `🚨` line (the human-readable _why_). Necessary so a reader or agent knows the rule, but not sufficient. A documented rule with no enforcer is policy on paper.
- **Hook** (`.claude/hooks/vowen/<name>/`): edit-time and tool-time enforcement. A `-guard` (PreToolUse, exit 2) BLOCKS a dangerous action before it happens. A `-nudge` (Stop or PreToolUse, exit 0) NUDGES when you can't hard-block. One surface per concern, never both a guard and a reminder for the same thing.
- **Lint rule** (`keel/<rule>` in `template/base/universal/.config/vowen/oxlint-plugin/`): commit-time and editor enforcement, for violations visible in source text or AST. Default `"error"` (never `"warn"`). Ship an autofix (`fixable: 'code'`) when the rewrite is deterministic.
- **Script** (`scripts/vowen/check/<name>.mts` wired into `check --all`): repo-wide structural or state invariants (drift, parity, file layout, cross-file consistency) that no single file's lint can catch. Also build-step automation for a "remember to run X" discipline. Make the flow run X itself or gate on its output, which beats a reminder when X is invokable.

The principle is itself enforced. `scripts/vowen/check/agent/md/rules-are-enforced.mts` (wired into `check --all`) fails the gate when a `🚨` rule in the CLAUDE.md keel block or a `docs/vowen/agents.md/` page cites no resolving hook, lint rule, or script. That is the policy-on-paper state this whole rule forbids. A rule that genuinely can't be coded carries an inline `<!-- enforcement: CATEGORY reason -->` opt-out, where CATEGORY is one of `human-review`, `off-machine`, or `installer`.

## Pick the layers that fire where the violation happens

Make a prohibited action fail at every applicable enforcement point. A code-shape rule wants a lint rule (CI plus editor), a CLAUDE.md line (the why), and, for AI-generated code, an edit-time hook. A build step wants automation plus a backstop reminder. Having one layer does not excuse the others. Choosing the surface per gap is the core decision the `codifying-disciplines` skill walks through.

## Each layer follows the coding rules

The enforcers are themselves keel code and obey every keel rule:

- **1 canonical definition, many references.** Define each refactor-sensitive value once. Store filesystem paths in `paths/*.mts`. Store command IDs, package script names, and module routes in one command map. Make consumers resolve values from their canonical source. Do not repeat literals across package scripts, hooks, guards, docs, or scripts. Generate required copies from the canonical source and check them for drift.
- **DRY into `_shared/`.** When a hook and a check script (or two hooks) need the same detection logic, lift it into a `.claude/skills/vowen/_shared/` lib (or `_shared/scripts/`) and import it. Note: that logic can be a parser, a regex set, an allowlist, or a shell-command AST walk. Copy-pasted detection drifts: one copy gets the fix, the other stays buggy, and a green gate hides the gap.
- **Tests are mandatory.** A codification without thorough tests (both arms, every branch, the bypass, pass-through, adversarial inputs) is not done. See the `codifying-disciplines` skill for the per-surface test matrix.
- **Standard code style.** `function` declarations, no `any`, `import type`, `getDefaultLogger()`, error messages that name What / Where / Saw-vs-wanted / Fix. The enforcer is not exempt from the rules it enforces.

## How this relates to the neighboring rules

- **`### Compound lessons into rules`** answers _when_ to codify: when the same finding fires twice. It is the trigger.
- **`### Lint rules: errors over warnings`** answers _how_ to build one specific layer (the lint rule) well.
- **`### Code is law`** (this rule) is the _umbrella_. Once you decide to codify (Compound lessons) you must cover all applicable layers, and each must be built to spec (1-path-1-ref, DRY, tests, style).
- **`/codifying-disciplines`** is the executor. It scans CLAUDE.md rules with no enforcer, repeated review feedback, build steps relying on memory, unchecked doc conventions, lock-step comments, and auto-memory entries. It ranks the gaps by blast radius and proposes the lowest-friction layer (or combination) per gap with a concrete diff.

## A documented-but-uncodified rule is itself a gap

The failure mode this rule exists to catch: a `🚨` line lands in CLAUDE.md, everyone nods, and nothing changes because no code fires when the rule is broken. If a discipline is worth a 🚨, it is worth an enforcer. When no enforceable surface exists today, say so in the rule and the detail doc. That happens when the violation isn't visible to any tool, or when the check needs off-machine state. Don't leave the reader assuming an enforcer exists. Otherwise, codify it.
<!-- enforcement: human-review - this paragraph describes the enforcement model itself (when a rule has no codeable surface); the 🚨 here is meta-prose, not a discipline with its own enforcer -->
