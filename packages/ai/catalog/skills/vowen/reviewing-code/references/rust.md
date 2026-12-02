# Rust correctness review

Use this reference for changed Rust code. Follow the parent review's evidence and
severity rules. Style, formatting, and documentation findings remain follow-ups.

## Ownership and public contracts

- Check that custom `Eq`, `Ord`, and `Hash` implementations use compatible fields.
  Test values that differ only in ignored metadata and values used as collection keys.
- Check conversions at input boundaries for overflow, truncation, and signedness.
  Test boundary values and error results against the declared API contract.
- Verify that public errors preserve information callers need for recovery. Check
  consumed resources and partial writes on failure, including cleanup after cancellation.
- Check semver effects before changing public fields, trait bounds, error variants,
  or exported dependency types. Prefer the smallest change that preserves callers.

## Async and shared state

- Follow lock guards and borrows across suspension points. Check lock order,
  callbacks under locks, and state left behind when a future is dropped.
- Add compile-time assertions for `Send` and `Sync` only where the API promises
  those traits. Assert returned futures too when callers use a multithreaded executor.
- Check that blocking operations and CPU-heavy loops cannot stall the executor.
  Use the repository's blocking-work boundary and bounded concurrency.

## Unsafe and FFI

- For each unsafe operation, identify the owner, lifetime, alignment, initialization,
  aliasing, and thread-safety requirements. Check all safe callers against them.
- Require the safety explanation to state why the operation is valid. An unsafe
  block or `Send` implementation does not prove its own preconditions.
- At FFI boundaries, check layout, null and length handling, allocation ownership,
  callback lifetimes, and unwinding behavior. Match the declared ABI's unwind rules.
- Use focused [Miri and fuzz checks](../../fuzzing/references/rust.md) for supported
  paths. Record unsupported platform behavior instead of treating skipped tests as proof.

## Evidence

Use a failing test, a concrete safe-call sequence, or a documented API contract to
support a finding. Reuse [port contracts](../../../../../../template/base/universal/docs/vowen/agents.md/conformance-runners.md#port-contracts)
when comparing language implementations. Do not introduce blanket trait, cloning,
feature, or panic bans based on this checklist.

References: [Rust API Guidelines](https://rust-lang.github.io/api-guidelines/),
[Rust Reference: undefined behavior](https://doc.rust-lang.org/reference/behavior-considered-undefined.html),
and [BeautifulRust](https://github.com/morganlinton/BeautifulRust/tree/c6f56d27a01739d404da2a554daaea023d7ddcca).
