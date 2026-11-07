# Token spend: match model + effort to the job

Mechanical, deterministic work runs on a cheap/fast model at low or medium effort. That covers keel→keel cascades, lint-autofix, rename/path migrations, and dumb-bit propagation generally. Reserve `opus` plus `high`/`xhigh`/`max` for the work that needs it: architecture, hard debugging, security review, anything with real judgment or wide blast radius.

The `token-spend-guard` hook nudges when a mechanical command runs on a premium model or high effort. Note: that covers a cascade, an autofix sweep, and a bulk rename. Treat the nudge as a signal to drop down a tier before continuing.

## The effort dial

Effort and model are separate dials. The effort dial (`low`/`medium`/`high`/`xhigh`/`max`) sets how much the model is willing to spend, not how capable it is. Thinking is adaptive: below `max` the model ignores budget it does not need, so wall-clock barely moves across `low`→`xhigh` on a task that does not warrant the spend. `max` is the only level that forces full spend, and that extra spend buys re-verification, not better answers - on a benchmark where every level returned correct results, the higher levels spent their seconds double-checking work the lower levels had already gotten right.

So default to `high` for judgment work and reserve `max` as a rare exception for when you specifically want the model to audit its own answer, a risky migration, a correctness-critical patch. Routine and mechanical work stays at `low`/`medium`. Picking `max` to chase correctness is the common mistake. It buys you a second pass over the same answer, not a better one.

Bypass when the premium tier is genuinely warranted for something that only looks mechanical (e.g. a rename that's actually a risky refactor): type `Allow model bypass` or `Allow effort bypass` verbatim in a recent turn.

Enforced by `.claude/hooks/vowen/token-spend-guard/`.

## Programmatic spawns pin both dials at the floor

The `token-spend-guard` hook governs the model and effort you pick interactively. Code that spawns an agent pins those dials in source, so the gate moves into a check. The two spawn shapes are `spawnAiAgent({…})` from `@fleet/lib/ai/spawn` and a Workflow `agent({…})`.

Every such call must name BOTH `model` and `effort`. A spread profile like `...AI_PROFILE.edit` carries neither, so the call itself has to set them. Leaving either off accepts whatever the CLI defaults to, which can be a premium model on high effort. That is the cost leak the dials exist to prevent.

The default is the floor: the cheapest model (`claude-haiku-4-5`, per `scripts/vowen/constants/model-pricing.json`) and the lowest effort (`low`). Spending above the floor is a real cost decision. A pricier model literal, or an effort literal above `low`, must be justified by a comment adjacent to the call. The comment can sit inside the options object or on the line above the call. When the model or effort comes from a constant or an options field rather than a literal, the value cannot be floor-checked statically, so only the pin-both rule applies there.

Enforced by `scripts/vowen/check/ai-spawns-have-paired-effort.mts` (run by `check --all`).

## Every `template/` edit needs a same-turn dogfood cascade

An edit under `template/` is a keel-canonical source. It has no effect on this repo's own live `.claude/` tree until it's cascaded into the keel's own checkout: `pnpm run dogfood:write`. Doing that in the same turn as the edit is the point: a `template/` change left un-cascaded for a later turn is a change nobody has actually run yet, including the author.

**The host repo gets the same cascade.** When the edit is in a member that the operator is actively working in (the host repo), the same-turn cascade runs there too: `node scripts/repo/commit-cascade/run.mts --target <host-repo> --fix`. A template edit left uncascaded in the host repo means the operator's statusline, hooks, and scripts run the old code while the keel runs the new one. The cascade keeps them in lockstep.

Use the deterministic sync command to propagate template changes.
`scripts/vowen/prepare.mts` regenerates the untracked skill mirror through
`scripts/vowen/gen/agents-skills-mirror.mts`.

The following checks cover synchronization and model selection:

- `.claude/hooks/vowen/dogfood-cascade-nudge/` - reminds after a `template/` edit with no same-turn `commit-cascade` run.
- `.claude/hooks/vowen/token-spend-guard/` - the model/effort dial covered above, so the cascade itself runs at floor cost.
- `scripts/vowen/check/ai-spawns-have-paired-effort.mts` - the audit gate, run by `check --all`.
