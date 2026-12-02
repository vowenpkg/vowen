# Decide whether to keep a performance change

Keep a change when its useful gains justify its measured costs and maintenance burden. Record the decision and its limits in `docs/repo/perf/journal.md`.

## Set the success criteria

Name the target operation, runtime, representative inputs, and primary metric before changing code. Include common inputs and cases that stress the changed behavior.

Derive the operation floor before editing. Count the required traversals, calls, allocations, bytes moved, and runtime boundaries. The floor guides hypotheses; it is not measured evidence.

Set practical limits for startup, latency, allocation, retained memory, and artifact size where those limits matter. Use a `3%` median slowdown against `data/perf-baselines.json` as the default critical-analysis threshold for tracked benchmarks. Repositories can set stricter domain limits when application requirements demand them.

Correctness and supported behavior must pass before accepting a performance gain. Check result identity, order, mutation, cleanup, errors, and supported runtimes where applicable.

## Check that the measurements support the claim

Use the same dependencies, build settings, fixtures, and measurement code for both variants. Record source hashes and runtime versions. Separate setup and correctness checks from measured work.

Build evidence in order: static candidate, reachability, frequency, mechanism, then impact. Stop at the highest supported rung. Do not call a static candidate a hot path or a profile sample a causal explanation.

Label reduced examples **model probe**. For production-code claims, record the source commit, real build command and versions, emitted artifact path and hash, source-map provenance, exact runtime command, and observed optimization tier.

Rotate variant order within each run. Run each arm in a fresh process. Keep individual rounds and their pairing. Samples from one process share runtime state, so do not treat them as independent experiments.

Compare an unchanged build with itself under the same settings. This control shows observed variation from the harness and runtime. Its range is descriptive. It does not establish statistical significance or a confidence interval.

Report absolute changes with percentages. A 20% reduction from 5µs saves 1µs. Explain why that saving matters to the measured operation.

Preserve unfavorable runs and controls. Investigate results that change direction or have large variation. Mark the outcome inconclusive when the measurements do not support a stable conclusion.

## Evaluate the costs separately

| Measurement               | Decision question                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| Timing                    | Does the target operation improve under normal conditions and important edge cases?           |
| Allocation rate           | Do allocated bytes or collections per unit increase?                                          |
| GC cost                   | Do total GC time, pauses, or promotion change?                                                |
| Retained memory           | After cleanup and collection, do caches remain bounded and removed objects disappear?         |
| Peak RSS                  | Does the process high-water mark stay within its limit?                                       |
| Artifact size and startup | Does the change increase transfer, parsing, loading, or initialization costs?                 |
| Maintenance               | Does the measured benefit justify branches, state, runtime assumptions, and additional tests? |

Allocation and retained memory answer different questions. Increased allocation does not prove a leak, but it can still increase collection costs. Measure both when a change affects object creation or ownership.

Keep profiling separate from timing. Record whether allocation sampling includes collected objects. For retained memory, allow cleanup tasks to finish before collection. Inspect retaining references when objects survive.

## State where the decision applies

Evaluate each supported runtime separately. A browser gain does not establish a Node gain. A microbenchmark gain does not establish an application gain.

Use measured operation frequencies when estimating application impact. Weight absolute costs using the same workload mix for both builds. Account for work outside the optimized operation. Do not average unrelated percentages into an overall speedup.

Without workload frequencies, describe the measured cases and make the acceptance judgment explicit. A benchmark summary with equal case weights describes that benchmark suite. It does not describe typical application use.

## Triage a regression over 3%

Crossing the `3%` threshold requires closer attention and critical analysis, not an automatic blanket revert. A first-pass slowdown can often be salvaged and improved once you inspect the real cause.

Run one source-directed investigation using profiles, disassembly, allocation traces, or harness checks. Then choose one of three paths:

- **Salvage and improve:** Refine the change to remove the overhead, then re-measure after the code edit. Narrow the fast path, guard costly cases, or remove spills and extra allocations.
- **Keep with justification:** Keep a remaining slowdown above `3%` only for a mandatory correctness or security fix, or an explicit accepted tradeoff with recorded evidence.
- **Revert cleanly:** Roll back when analysis shows the design cannot recover. Record the dead end in `docs/repo/perf/journal.md` and move to the next idea without re-benchmarking the reverted state.

Keep useful neutral changes that stay at or below `3%` without a consistent slowdown. Do not repeat unchanged benchmark runs to wait out variance.

## Record the outcome

| Outcome               | Required explanation                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------ |
| Keep                  | State the repeatable benefit, accepted costs, and workload where the change applies.       |
| Keep with a tradeoff  | Name the slower or larger cases and explain why the supported gains justify them.          |
| Investigate / salvage | Name the metric over `3%`, the suspected cause, and the targeted refinement to test next.  |
| Reject                | Identify the failed requirement, unacceptable cost, or complexity that outweighs the gain. |
| Inconclusive          | Identify the uncertainty and the next measurement needed to resolve it.                    |

Include before and after values, commands, raw reports, controls, and correctness checks. Name the evidence that would reverse the decision and the revert path. Large gains elsewhere do not automatically excuse a severe regression in a supported workload.

Use `.vowen/scripts/bench/comparison.mts` to summarize paired measurements and controls. Use `.vowen/scripts/bench/regression.mts` to check tracked medians against `data/perf-baselines.json` under the `3%` threshold. Both helpers report structured evidence; the maintainer makes the final decision.
