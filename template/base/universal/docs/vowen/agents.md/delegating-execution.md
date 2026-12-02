# Delegating execution

Keep routine planning, dependency decisions, verification scheduling, and review in the capable main agent. A phase does not require a separate agent.

## Placement

1. Plan in the main loop. Reuse an existing plan when its source and scope still fit.
2. Keep coupled implementation with one owner. Delegate independent work when separate context or parallel execution helps.
3. Keep ordinary review in the main loop. Use an independent reviewer for security-sensitive changes or when the user requests independence.
4. Return corrections to the implementation owner. Reassign a completed agent through the host's supported operation. A message alone may not restart it.

Use separate agents for isolated implementation, independent research, distinct permissions, or independent review. Do not spawn a planner only to repeat context already held by the main agent.

## Models and entry points

Placement and model selection are separate decisions. Preserve explicit user model and effort choices. Report unsupported choices before delegation. Do not substitute a model silently.

Default routes come from `.vowen/scripts/lib/delegating-execution/route.mts`. Do not copy model-generation tables into prose. Follow [Fable fallback requirements](fable-fallback.md).

The delegation skill supplies guidance in the current context. The saved `.claude/workflows/delegating-execution.js` returns a main-owner brief by default. Set `delegate: true` only for intended separate-agent execution. Supply `planDocPath` to reuse a completed plan.

The saved workflow cannot assume a native resume API. It returns follow-up findings for the implementation owner. The caller must reassign that owner through the host's supported operation and verify completion.

## Ownership and verification

Each implementation agent owns one feature and one worktree. Preserve ownership, permission checks, heavy-job admission, and independent security review.

Assign one verification owner. Run focused checks through registered runners. Record the exact source SHA and pending checks. A busy test slot means pending work. Do not bypass admission or start retry loops. Do not require workers to create more agents for test repairs.

Plans belong in `.claude/plans/`. Record files, rules, done checks, owners, and unresolved findings. Do not commit runtime reports.

## Measurement

Record complete task outcomes, elapsed time, waiting, repeated reads, model usage, and cost where available. Compare the same tasks and model choices. Retain independent-review and ownership cases. Do not claim savings from fewer spawns alone.

The [Anthropic article](https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop) motivates this policy. It does not establish measured vowen performance. Do not install its reference kit as vowen infrastructure.
