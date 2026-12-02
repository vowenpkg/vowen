# Measured spawn cost

Measured on `no-tail-install-out-guard` (vowen, 2026-07-30):

| Entry point                           | Cost per call |
| ------------------------------------- | ------------- |
| `spawn(node, [hook])` + JSON on stdin | **136 ms**    |
| `import` + `findOffendingPipe(cmd)`   | **0.002 ms**  |

These historical per-call measurements differ by about 68,000 times. They are
an example of repeated startup cost, not a prediction for another host or runner.

One cover run captured **2454 spawned children**. Multiplying by 136 ms gives
about 334 seconds of estimated cumulative startup work. Parallel workers can
overlap that work, so this estimate does not establish its share of wall time.

Use the existing decision function for logic cases and retain distinct process
contracts as CLI tests. Measure the changed suite before claiming a speedup.
