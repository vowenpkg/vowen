# Diagnosing bugs

For hard bugs and performance regressions, build a focused reproduction command and run it once before developing causal hypotheses.
State the command and its observed failure before the hypothesis.
Source inspection and evidence collection can establish the reproduction.
If reproduction needs unavailable access or artifacts, collect independent evidence and report the missing input.
Do not claim a verified cause or fix without supporting results.

Adapted from `mattpocock/skills/diagnosing-bugs`.

## Procedure

Use the [diagnosing-bugs skill](../../../.claude/skills/vowen/diagnosing-bugs/SKILL.md) for reproduction, investigation, regression verification, and completion criteria.
The skill owns the procedure. Follow [code-first-then-ai](code-first-then-ai.md) for deterministic operations and agent judgment.

## Enforcement

The reproduction requirement is a procedural gate.
The `unbacked-claim-nudge` checks for evidence when an agent claims a fix or cause.
A transcript keyword check cannot reliably identify a causal hypothesis, so this requirement does not add another heuristic hook.
