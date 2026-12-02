---
name: optimizing-performance
description: Audits performance in Rust, Go, C++, JS/TS, parsers, Node addons, and WebAssembly.
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# Optimizing Performance

Treat performance as a measured property of a representative workload. A fast-looking
rewrite, compiler attribute, native addon, or WebAssembly feature is not an optimization
until it improves the target metric without breaking correctness, portability, or memory
limits.

## Workflow

1. Define the workload and success metric: p50/p99 latency, throughput, startup time,
   binary size, peak RSS, allocations, or GC work. Record machine, runtime/compiler,
   build mode, input mix, and baseline.
2. Derive the operation floor: the fewest required traversals, calls, allocations, bytes
   moved, and runtime boundaries. Treat the floor as a target, not a measured result.
3. Profile the release-like artifact. Classify the bottleneck as algorithmic, allocation/
   memory, parser/data layout, compiler/codegen, runtime boundary, concurrency, or I/O.
4. Read the matching reference before proposing a change. Use the language reference for
   implementation scans; use the compiler reference only for a measured hot/cold or
   build-pipeline issue.
5. Make one causal change. Preserve public behavior, error handling, portability targets,
   and memory ownership. Add a fallback whenever a target capability is optional.
6. Re-run the identical benchmark and correctness suite in isolation on the same ISA and
   runtime. Compare tracked medians against `data/perf-baselines.json` with
   `.vowen/scripts/bench/regression.mts` (default threshold: `3%`). Report the delta,
   variance, memory/allocation effect, build/startup effect, and remaining uncertainty.
7. Apply [the decision criteria](../../../../../../template/base/universal/docs/vowen/perf/decisions.md).
   Treat a `> 3%` median regression as a critical-analysis gate, not an automatic blanket
   revert: run one source-directed investigation (profile, disassembly, allocation trace,
   or harness audit) to see whether you can salvage and improve the optimization before
   reverting, or document a mandatory correctness/security justification. Record the
   verdict, accepted costs, reversal evidence, and revert path.
8. When you revert to a previously measured baseline, skip re-benchmarking the reverted
   state and move to the next hypothesis. When a verified win lands on one target or hot
   path, audit sibling targets and hot paths to port the win before moving on.

## Evidence protocol

Build claims one rung at a time: static candidate, reachability, frequency, mechanism,
then impact. Stop at the highest supported rung. Static scans rank investigation; they do
not prove a hot path. Profiles find frequency; they do not set the performance target.

Label reduced examples as **model probe**. A model probe explains only its modeled
mechanism. Shipped-code claims name the source commit, build command and versions,
emitted artifact path and hash, source-map provenance, exact runtime, and observed runtime
tier. Never infer an optimization tier from warmup count.

Run A/A and A/B arms in separate fresh processes. Rotate arm order and retain every run.
Report timing, allocation rate, GC time and pauses, retained memory after cleanup, and peak
RSS as separate metrics. One memory metric cannot substitute for another.

## Expert audit lenses

| Situation                                   | Read first                                                               | Look for                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Compiler, hot/cold paths, inlining, PGO/LTO | [compiler](references/compiler.md)                                       | release mode, representative profiles, code-size and portability trade-offs    |
| Parser or tokenizer                         | [parser data-oriented design](references/parser-data-oriented-design.md) | copied text, pointer-rich ASTs, allocation per token/node, scattered passes    |
| `.node` addon or JS/native boundary         | [Node native boundaries](references/node-native-boundaries.md)           | startup/load time, value conversion, copies, tiny calls, blocking event loop   |
| Wasm or worker/shared memory                | [WebAssembly capabilities](references/webassembly-capabilities.md)       | artifact probes, feature variants, transfer/share ownership, boundary batching |
| Rust                                        | [Rust](references/rust.md)                                               | cloning, growth reallocations, iterator/code-size balance, release profile     |
| Go                                          | [Go](references/go.md)                                                   | allocs/op, escape, slice/map growth, GC, contention, pprof                     |
| C++                                         | [C++](references/cpp.md)                                                 | allocation/indirection, aliasing/lifetime, virtual dispatch, build flags       |
| JavaScript or TypeScript                    | [JavaScript/TypeScript](references/javascript-typescript.md)             | allocation churn, object-shape instability, deopts, string/UTF work, crossings |

## Required report shape

For every kept optimization, state:

- **Evidence:** profiler/benchmark artifact and the representative workload.
- **Cause:** the concrete cost and why the change reaches it.
- **Trade-offs:** code size, build time, memory, portability, maintenance, and tail latency.
- **Safety:** correctness tests, ownership/lifetime rule, and capability fallback where needed.
- **Result:** before/after values with enough repetitions to distinguish noise.
- **Verdict:** keep, keep with trade-off, investigate/salvage, reject, or inconclusive;
  include the evidence that would reverse it and the revert path.

## Guardrails

- Never enable CPU features, PGO, LTO, unsafe code, pooling, SIMD, a compiler hint, or a
  Wasm proposal globally because it sounds faster; scope and measure it.
- Do not benchmark debug artifacts, cold one-shot runs when steady state matters, or a
  microbenchmark as a substitute for a production parser/service workload.
- Run benchmarks in isolation and do not repeat unchanged runs hoping variance clears; a
  `> 3%` median regression triggers one source-directed critical analysis to salvage,
  justify, or revert. Keep useful changes at or below `3%` when there is no consistent
  regression.
- Do not cross JS/native/Wasm boundaries per token, AST node, or byte when a batch or
  typed buffer can express the same work.
- Keep a portable baseline for a distributable. `target-cpu=native` and experimental host
  features are not a distributable default.

## Portable SIMD

Portable SIMD is RUNTIME CPU DISPATCH: one binary detects the CPU at run time and uses
AVX2/NEON when present, scalar/SSE2 otherwise. This is the only way a distributed SIMD path
both goes fast on new CPUs and runs at all on old ones.

<details>
<summary><b>The five SIMD rules</b> - matching the microarch pin to who controls the target, the compare-and-reduce scan kernel, byte-identical correctness testing, why the optimizer will not autovectorize a data-dependent scan, and where the per-language mechanics live</summary>

- **Match the microarch pin to who controls the target.** Anything distributed to CPUs you
  do NOT control must NOT pin above the minimum supported microarch: no `-C target-cpu=native`,
  no baseline `-C target-feature=+avx2`, no `GOAMD64=v2|v3|v4`, each bakes in the build
  machine's ISA and SIGILLs on older CPUs. Note: that's published npm natives, downloadable
  CLIs, and release artifacts. Use runtime dispatch instead. A CONTROLLED target - a homogeneous
  vowen, a constrained container, a per-microarch build matrix with a selecting loader, or a
  local build where build host == run host - MAY pin to the guaranteed floor, never to
  `native` on a random build box, and records why. Enforced by
  `.vowen/scripts/check/build-microarch-is-portable.mts`; a pin passes when annotated
  `# microarch-pin: local-profiling | removable: YYYY-MM-DD` or
  `# microarch-pin: controlled-target - <justification>`.
- **The scan kernel is compare-and-reduce.** Load a 16/32-byte chunk, run class compares,
  OR the class masks, extract to a scalar bitmask, find the first boundary with a
  count-trailing-zeros, then a scalar tail handles the sub-stride remainder.
- **Correctness is sacred.** A SIMD path must be byte-identical to its scalar reference -
  ship a SIMD-vs-scalar differential test plus an exhaustive delimiter-at-every-offset test,
  and validate end to end.
- **The optimizer will not autovectorize a data-dependent scan.** Compilers autovec simple
  counted loops over contiguous numeric slices, not find-first-of-a-byte-set scans; those
  need explicit SIMD or a `memchr`-family primitive. Profile first; measure in release only.
- Language mechanics live in [Rust](../optimizing-rust-performance/SKILL.md),
  [Go](../optimizing-go-performance/SKILL.md), and
  [C++](../optimizing-cpp-performance/SKILL.md); lexer/scan specifics in
  [parser performance](../optimizing-parser-performance/SKILL.md).

</details>
