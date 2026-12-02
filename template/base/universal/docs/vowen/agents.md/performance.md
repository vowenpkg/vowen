# Performance rules

Measure the operation affected by a change and check its behavior. Follow the [performance practices](../perf/practices.md) for experiment design, source identification, and result storage. Keep implementation details in `docs/repo/perf/design.md` and experiment results in `docs/repo/perf/journal.md`.

## Measure representative work

Compare variants with the same runtime, inputs, and measurement steps. Alternate variants in one process when possible to reduce drift between runs. Check correctness outside the timed operation, and report where the result applies.

Before benchmarking repeated work, count how often the repeated pattern occurs in the repository's real data - for example, how many entries in a real lockfile would repeat the work in one run. Follow the [performance practices](../perf/practices.md) premise rule: if the work happens at most once per run, there is nothing to save and the added bookkeeping is pure overhead, so the idea is closed before any benchmark.

Use the [profiling practices](../perf/profiling.md) to distinguish elapsed time, allocation, retained memory, and total process memory. Record the command and enough input data to reproduce the result.

## Order conditions by measured cost

Measure both the cost of a condition and how often it rejects an input. A cheap condition can avoid an expensive check. A more selective condition can also justify running first. Selectivity means the fraction of inputs that a condition rejects.

Reorder conditions only when their side effects and observable behavior stay the same. Property access can invoke a getter, and a function call can change state or throw. Check these behaviors before changing evaluation order.

Use information already available, such as a count or a parsed tag, before computing it again. Review the emitted order when a generator wraps conditions around earlier output. Source order alone does not establish execution order.

## Avoid work before starting it

Reject an operation early when an inexpensive check proves that it cannot succeed. Check known input sizes before constructing a result that will be discarded.

Use an existing index or summary when it can avoid visiting individual items. A filter that rejects a possible match changes correctness. A filter that retains extra candidates can still be useful if a later check verifies the result.

Measure how many candidates a filter removes. Disable or bypass the filter when maintaining and reading it costs more than the work it saves. Reassess that choice when the input changes.

## Investigate regressions over 3%

Run benchmarks one at a time in isolation on the same hardware, ISA, and runtime. Compare tracked medians against `data/perf-baselines.json` with `.vowen/scripts/bench/regression.mts` (default threshold: `3%`). Keep useful changes that stay within `3%` when they show no consistent slowdown.

A median regression above `3%` is a critical-analysis gate, not an automatic full revert. Pause and inspect the real cause first. Many slowdowns can be salvaged and improved by narrowing the fast path, guarding costly cases, moving cold work out of hot loops, or removing spills and extra allocations.

Run one source-directed investigation per regression concern instead of repeating unchanged benchmark runs. Resolve a `> 3%` slowdown in one of three ways: salvage the change back within `3%`, document a mandatory correctness or security justification, or revert cleanly. When you revert to a previously measured baseline, skip re-benchmarking the reverted state and move to the next hypothesis. When a verified win lands on one target or hot path, audit sibling targets and hot paths to port the win before moving on.

## Record the decision

Record the hypothesis, measured operation, command, result, decision, and correctness checks. Keep rejected ideas and inconclusive results with their evidence. Give each entry a title that identifies the behavior under study.

Follow the [cache practices](../perf/caching.md) when reusing results. Follow the [asynchronous work practices](../perf/async-work.md) when work retains handlers, queued values, or resources after it finishes.
