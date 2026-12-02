# JavaScript and TypeScript performance audit

Benchmark the deployed Node/browser version after warmup, and capture CPU/heap profiles and
deoptimization evidence when available. TypeScript types disappear at runtime: optimize the
generated JavaScript, allocation behavior, and host boundary.

## Scan for these costs

- object/array/closure creation in token or byte loops; use reusable local state or typed
  tables when profiling attributes time/GC to allocation.
- changing object property order, adding/deleting fields after construction (`vowen/no-delete-deopt`), mixed element
  kinds, and polymorphic/megamorphic property data types or call sites in hot loops; construct stable record shapes or classes with consistent property types.
- `Object.create(null)` and `{ __proto__: null }` allocations that push objects into V8
  dictionary mode; use `Object.setPrototypeOf({ ... }, null)` for one-off null-prototype
  objects or a null-protoed class (`Object.setPrototypeOf(Cls.prototype, null)`) for
  repeated hot-path instances (enforced by `vowen/no-slow-null-prototype`).
- `split`, regex, substring, concatenation, JSON conversion, `Array#map/filter/reduce`, or
  `forEach` allocating intermediate data in the hot path.
- per-token callbacks, promises, dynamic imports, native/Wasm crossings, and worker messages.
- UTF-16 indexing assumptions when parser offsets are defined in UTF-8 bytes or code points.

## High-value checks

- Keep parser input as bytes/typed arrays where the grammar permits; use offsets and numeric
  tags, materializing JS strings/nodes at a chosen API boundary.
- Pre-size arrays only from bounded estimates. Do not create sparse arrays or retain giant
  reusable buffers without measuring peak heap.
- Prefer a straightforward loop when it removes measured allocation/callback overhead, but
  do not rewrite readable code solely to imitate engine internals.
- Keep function inputs and object shapes monomorphic in an actual profiled hot path. This is
  a design constraint, not a reason to rely on a particular undocumented V8 optimization.
- Measure import/startup separately from steady state; move optional native/Wasm loading off
  the critical path only when the delayed cost is acceptable.

## Verification

Use corpus tests, Unicode/error cases, and repeatable benchmarks. Build the real package.
Record the source commit, build command and versions, emitted artifact path and hash, and
source-map path. Label a reduced example **model probe**; it cannot prove shipped behavior.

Run each A/A and A/B arm in a fresh process. Warm until the runtime reports the observed
tier, not for a fixed iteration count. Compare median and tail latency, allocation rate,
GC time and pauses, retained heap after cleanup, peak RSS, and startup separately. Re-run
on all supported Node/V8 versions after an engine-sensitive change.

### V8 profiler & deopt verification

Always verify V8-targeted changes against the deployed Node/V8 runtime:

- **Deopt trace**: `node --trace-deopt <script>` — confirm zero steady-state bailouts (`wrong map`, `dependent field type changed`, `Insufficient type feedback`) in hot paths.
- **Official V8 CPU profiler & tier breakdown**: `node --prof --no-logfile-per-isolate --logfile=/tmp/v8.log <script> && node --prof-process /tmp/v8.log` — confirm hot functions reach TurboFan (`*`) rather than staying in Maglev (`+`) or Sparkplug (`^`).
- **Full V8 trace log** (for V8 System Analyzer / Deopt Explorer): `node --prof --log-deopt --log-ic --log-maps <script>`.
- **`@e18e/deopt`**: modern CLI deopt/IC analyzer (prefer over unmaintained `v8-deopt-viewer` / `deoptigate`), catalog-pinned in `devDependencies` (`"@e18e/deopt": "catalog:"`) for JS/TS repositories.
