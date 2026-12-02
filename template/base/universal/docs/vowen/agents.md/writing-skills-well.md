# Writing skills well

Use this document when adding or revising a vowen skill.
Pair it with [agents-and-skills.md](agents-and-skills.md) for naming and scope.
Keep deterministic operations in tested scripts, following [code-is-law](code-is-law.md).

Adapted from `mattpocock/skills/writing-great-skills`.

## Scope and completion

Apply the [OpenAI skill guidance](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra) across supported models:

- Describe the specific task that selects the skill. Avoid triggers that cover an entire technology or unrelated work.
- Define the result and how to verify it. Use fixed sequences for dependency order, safety, or fragile operations.
- Load references when their subject applies. Keep shared constraints in the entry; link details needed only for particular tasks.
- Preserve authorization across steps. Continue authorized fixes through verification; request approval only when the next action requires it.
- Rerun affected checks after changes or failures. Repeat broader checks only when evidence or repository requirements justify them.
- Review model-specific workarounds when models change. Preserve operational constraints; remove instructions without a demonstrated purpose.

`AGENTS.md` remains an alias of `CLAUDE.md`. Link existing repository rules from skills instead of duplicating them.

## The vowen step shape: script first, AI residue

This is the vowen's defining adaptation. Every skill step that has a
deterministic script equivalent **defers to that script**; the AI step owns only
the **residue** the script can't resolve. This is the
[`code-first-then-ai`](code-first-then-ai.md) rule
applied to skill structure: `ai-lint-fix` runs `lint --fix` first and spawns AI
only for the custom `vowen/*` rules oxlint can't autofix. A skill that hand-walks
the agent through something a `.mts` already does is the anti-pattern the
`defer-to-script-nudge` hook flags. Skills/commands/agent docs are **thin
wrappers**. The heavy lifting lives in a backing `node scripts/.../*.mts`.

## Invocation: model-invoked vs user-invoked

Two choices, trading different costs:

- **Model-invoked** keeps a `description`, so the agent fires it autonomously and
  other skills can reach it. It costs **context load**: the description sits in
  every turn's window vowen-wide. Use only when the agent must reach it on its own.
- **User-invoked** (`disable-model-invocation: true`) strips the description from
  the agent's reach: zero context load, but it spends **cognitive load** (you must
  remember it exists). Make a skill user-invoked when it only ever fires by hand.

The vowen runs lean on context; default to the cheaper option. A reference-only
authoring doc like this one lives in `docs/vowen/agents.md/` (loaded on demand),
**not** an always-loaded `.claude/rules/vowen/` file. Putting rarely-needed
reference in the always-loaded tier is itself a no-op tax on every session.

## Information hierarchy

A skill mixes two content types: **steps** (ordered actions in `SKILL.md`) and
**reference** (facts consulted on demand). Rank each by how immediately the agent
needs it:

1. **In-skill step** - an action needed for the requested workflow. Each ends on a
   **completion criterion**: the checkable condition that says the work is done.
   Make it checkable (can the agent tell done from not-done?) and, where it
   matters, exhaustive ("every modified file lint-clean", not "fix the lint"). A
   vague criterion invites **premature completion**.
2. **In-skill reference** - a rule or fact in `SKILL.md`, consulted on demand.
3. **External reference** - pushed out into a linked file (`reference.md`), reached
   by a **context pointer**, loaded only when the pointer fires.

**Progressive disclosure** is the move down the ladder so the top stays legible.
Inline what every **branch**, a distinct path through the skill, needs; push behind
a pointer what only some branches reach. **Co-location**: keep a concept's
definition, rules, and caveats under one heading so reading one part brings its
neighbours.

## Pruning

- **Single source of truth** - one authoritative place per meaning; changing
  behaviour is a one-place edit. (Vowen-wide: rosters/pins/pricing in one canonical
  file; see [`single-source-of-truth`](single-source-of-truth.md).)
- **Relevance** - does each line still bear on what the skill does?
- **No-ops** - remove generic encouragement and repeated instructions. If an observed failure needs guidance, state the decision or completion condition.

## Voice

A skill's prose is a vowen surface: it follows
[`prose-style-and-doctrine`](../../../.claude/rules/vowen/prose-style-and-doctrine.md).
Lead with the point, decide fast and name the reversal condition, cut hedges and
throat-clearers, evidence over assertion. A skill that reads like marketing copy
spends tokens without changing behaviour.

## Failure modes

- **Premature completion** - ending a step before it's done. Sharpen the
  completion criterion first (cheap); only if it's irreducibly fuzzy _and_ you see
  the rush, split the sequence to hide post-completion steps.
- **Duplication** - the same meaning in more than one place; costs maintenance,
  tokens, and inflates a meaning's rank.
- **Sediment** - stale layers that settle because adding feels safe and removing
  feels risky. The default fate of any skill without a pruning discipline.
- **Sprawl** - a skill too long even when every line is live. Cure with the ladder:
  disclose reference behind pointers, split by branch or sequence.
- **No-op** - a line the model already obeys by default; load paid to say nothing.

## Validation

Run the existing `skills-are-well-formed` and `skill-system-is-coherent` checks after changing skill metadata or routing.
They validate structure, description budgets, catalog limits, and declared handoffs.
Review trigger meaning separately: a short description can still select the wrong task.
For a changed trigger, compare an intended request with a related request that should not select the skill.
These checks do not measure model behavior. Record observed routing failures before adding another instruction.
