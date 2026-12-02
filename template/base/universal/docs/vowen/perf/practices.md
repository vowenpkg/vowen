# Performance practices

Use these practices when measuring speed or memory use. Keep the commands and results for each repository in `docs/repo/perf/`.

## Organize the documentation

Follow the [documentation practices](../development/documentation.md) for ownership, names, prose, and generated data.

Use `practices.md` for instructions on how to measure and evaluate changes. Put shared instructions in `docs/vowen/perf/`. Put repository-specific commands and measurement rules in `docs/repo/perf/practices.md`.

Use `docs/repo/perf/design.md` to explain how the implementation works and why it uses that design. Use `docs/repo/perf/journal.md` to record experiments, results, and decisions. Give each experiment a descriptive title. Do not organize the journal by work sessions or audit rounds.

Keep maintained `README.md` files at the repository root. Preserve filenames owned by upstream projects. Store recorded benchmark inputs and generated reports under `assets/bench/`, and track them in Git. Generate reports from the recorded inputs so another developer can check the calculations.

## Choose what to measure

State the expected improvement before changing the code. Name the operation being measured, such as construction, the first query, or repeated queries. Use inputs that represent normal use and inputs that stress the changed behavior.

Before benchmarking an optimization for repeated work, count how often the repeated pattern actually happens in the repository's real data - its lockfiles, caches, or recorded fixtures. The question is simple: in one real run, does the work you want to remove happen once or many times?

A real example shows why the count decides the question. A package manager added a cache for a per-package file list, so that installing the same package into several folders would read the list once instead of once per folder. Benchmarks on that repeat case looked strong. A maintainer then counted the real data: the dependency graph held 1,264 packages and only 2 shared a file list with another. The repeat case was 0.2 percent of reality; the cache's extra bookkeeping ran on every install. The change was withdrawn.

A second proposal cached manifest reads. The count showed that 55 percent of lockfile edges repeated an earlier package-and-version lookup. The proposal was retained because the cache could avoid those repeated reads.

Run the frequency count before writing the benchmark, and put both counts in the review description next to the measured numbers. State which measured case the real frequency exercises. If the repeats do not occur in the data, drop the idea no matter how good the isolated percentage looks.

Keep the runtime, machine, ISA, inputs, and measurement steps comparable. Run benchmarks one at a time in isolation so CPU and cache contention do not skew the median. Alternate the old and new implementations in the same process when possible. Report the median, the variation between samples, and the sample count. The median is the middle value after sorting the samples.

Load varying inputs that the runtime cannot replace with a constant result. Check correctness outside the timed operation. Run profiling separately from timing because the profiler adds work of its own.

## Watch the 3% regression threshold

Pin tracked benchmark medians in `data/perf-baselines.json`. Use a `3%` median regression threshold by default unless the repository sets a stricter limit. Keep useful changes that stay within `3%` when they show no consistent slowdown.

A slowdown above `3%` does not force an immediate full revert. Treat it as a signal to pause, look closer, and run critical analysis on the change. Many promising optimizations regress on the first pass and recover once you refine them.

Run one source-directed investigation for each regression concern. Inspect profiles, disassembly, allocations, branches, or measurement setup before running another benchmark. Do not repeat unchanged benchmark runs hoping noise disappears.

Look for ways to salvage and improve the change before reverting it:

- Narrow the fast path or guard the costly case.
- Move cold setup or fallback work out of the hot loop.
- Remove extra allocations, copies, or register spills.
- Fix a measurement defect or unfair comparison.

If a refined change recovers within `3%`, keep it and update `data/perf-baselines.json` after parity checks pass. If a mandatory correctness or security fix causes the slowdown, document the reason and evidence in `docs/repo/perf/journal.md`. If critical analysis shows the design cannot recover, revert it and record why in `docs/repo/perf/journal.md`. Move straight to the next idea without re-testing the reverted baseline.

When an optimization wins on one target or hot path, check sibling targets and hot paths to port the same gain before moving on. Use `.vowen/scripts/bench/regression.mts` to check measured medians against `data/perf-baselines.json`.

## Separate allocation from retained memory

Allocation is the memory requested while an operation runs. Retained memory is the memory still reachable after the operation finishes. A heap snapshot shows retained objects and the references that keep them alive. Allocation sampling estimates the memory requested during execution. Whether it includes objects that were later collected depends on the profiler settings.

Neither measurement describes all memory used by the process. Native code and other runtime resources can use memory outside the JavaScript heap.

Let cleanup tasks and observers finish before measuring retained memory. Inspect the references that keep objects alive. Memory above the starting value does not, by itself, prove a leak.

Record which modules and caches the measured instances share. Preserve source hashes, runtime versions, input descriptions, and raw samples with the results. A source hash identifies the exact code that produced a measurement.

## Record the decision

Use the [decision criteria](decisions.md) to assess correctness, measurement variation, practical effects, memory costs, and maintenance. Record accepted tradeoffs and inconclusive outcomes.

For each experiment, describe the hypothesis, measured operation, command, result, decision, and correctness checks. Record rejected ideas and inconclusive results with the evidence that ruled them out. State any follow-up work separately from completed work.

Explain where each result applies. Do not add percentages measured against different starting versions. Do not present an improvement to one operation as an improvement to the whole application. Report sampled allocation as an estimate.

The [performance rules](../agents.md/performance.md) explain how to order checks and avoid unnecessary work. The [parser journal](https://github.com/example-org/ultrathink/blob/main/docs/repo/perf/journal.md) provides examples of recorded experiments.

For long-running tasks, follow the [asynchronous work guidance](async-work.md) to account for promise handlers, queued results, and cleanup. For build measurements, follow the [cache guidance](caching.md) to separate reuse from fresh work.

Use the [profiling guidance](profiling.md) to choose measurements and verify that the intended processes were captured.

For commit, landing, and push latency, follow the [Git operation guidance](git.md).
It covers phase receipts, batched Git reads, overlapping API reads, and the checks that remain within delivery.

For generated logos and icons, follow the [SVG optimization guidance](svg.md), including SVGO’s `convertPathData` plugin and visual checks before lowering `floatPrecision`.
