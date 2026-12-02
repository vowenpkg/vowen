---
name: diagnosing-bugs
description: Investigate unclear bug causes with targeted reproductions, evidence, and regression checks.
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# diagnosing-bugs

Investigate hard bugs with a focused reproduction and evidence. Use source inspection, logs, and existing tests to locate the failing behavior.
Doctrine and vowen adaptations:
[`diagnosing-bugs.md`](../../../../../../template/base/universal/docs/vowen/agents.md/diagnosing-bugs.md). Apply the phases that resolve the current uncertainty.

## Phase 1 - Build the loop

Construct one **named, agent-runnable** command that drives the bug code path and
asserts the user's exact symptom - a failing `pnpm test <file>`, a CLI+snapshot
diff, an `httpJson` script, a trace replay, a bisection/differential loop. Never a
throwaway harness you delete after.

Make it **tight**: fast (seconds), deterministic (pin time, seed RNG, freeze the
network with `nock`), sharp (asserts the symptom, not "didn't crash"). For a flaky
bug, raise the reproduction rate until it's debuggable.

**Completion criterion:** record a command that reproduces the symptom and its observed result.
Read the relevant source and inspect available evidence to construct that command.
If reproduction needs unavailable access or artifacts, state the gap and continue independent evidence collection.
Ask for missing information only when it blocks the next necessary step.
Run the bounded reproduction once and observe the reported failure before developing causal hypotheses.
If reproduction remains unavailable, report the evidence gap without claiming a verified cause or fix.

## Phase 2 - Reproduce + minimise

Run the loop; watch it go red on the **user's** symptom (not a nearby one). Then
reduce inputs and configuration when that helps distinguish causes. Preserve the observed failure.
A working reproduction need not be minimal before investigation continues.

## Phase 3 - Hypothesise

Choose the next hypothesis from the evidence. State the result that would confirm or reject it.
Compare alternatives when the evidence supports several causes. Continue with a bounded probe without requiring a review checkpoint.

## Phase 4 - Instrument

One variable per probe, mapped to a specific Phase-3 prediction. Prefer a
debugger/REPL over logs. Tag every debug log `[DEBUG-<hex>]` so cleanup is one
grep - never "log everything and grep". Perf bugs: measure a baseline first
(`performance.now()`, profiler, query plan), then bisect.

## Phase 5 - Fix + regression test

Add or reuse a regression test at the entry point that exercises the observed failure.
Use test-first sequencing when requested. Vowen test doctrine: public
interface, highest available entry point, vitest in `test/` (members co-locate;
vowen hook/lint-rule tests in `test/repo/`), never `node:test`, never
source-text assertions. Confirm that the regression fails without the fix and passes with it.
If that comparison cannot run, report the limitation and the evidence available.

## Phase 6 - Cleanup + post-mortem

Remove temporary `[DEBUG-` instrumentation. Run affected tests and required repository checks.
Reuse passing results when their inputs are unchanged. Commit with the
**root cause named** in the message (`fix(<scope>): <root cause>`). If this is the
second occurrence of the same shape, search the repo for siblings before closing
(variant analysis).
