/*
 * @file Canonical vowen backlog thresholds — the ONE source for how big a
 *   violation set has to be before an agent stops and asks.
 *
 *   A new rule almost always lands with violations behind it. The vowen answer
 *   is to fix them in the same change, never to park them in a burn-down list
 *   (see `docs/vowen/agents.md/no-burn-down-lists.md`). That answer needs a
 *   number: below it, burning the backlog down is ordinary work and pausing to
 *   ask wastes the operator's turn; above it, the change is large enough that
 *   the operator should choose between fixing, narrowing the rule, or holding
 *   it back.
 *
 *   Consumers:
 *
 *   - the agent landing a new check or lint rule, per the CLAUDE.md bullet
 *   - `.vowen/scripts/check/no-burn-down-lists.mts`, which reports
 *     the tracked lists an agent is expected to empty
 */

/**
 * Violations an agent burns down without asking.
 *
 * At or below this count, fix the set and land it. Above it, report the count
 * and let the operator pick: fix, narrow the rule so it lands clean, or hold
 * the rule until its backlog is paid down.
 */
export const BURNDOWN_PROMPT_THRESHOLD = 500
