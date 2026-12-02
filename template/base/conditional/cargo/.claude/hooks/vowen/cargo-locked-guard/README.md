# cargo-locked-guard

Capability-gated hook for Rust repositories. It blocks direct Cargo commands
that resolve or build dependencies unless they use `--locked` or `--frozen`.
Use `cargo update` when intentionally changing the selected dependency graph.

After edits to Cargo dependency or build settings, it nudges the author to
review `Cargo.lock`, inspect `cargo tree --locked --edges normal,build`, and
review new build scripts or proc macros. Cargo has no `no-build` option, so this
part is a review prompt rather than an automated allow/deny rule.

The hook recognizes Cargo commands inside shell command chains and supported
wrappers. Arguments after Cargo's `--` belong to the test or application and
cannot satisfy the lock requirement. `cargo fmt` and `cargo update` are allowed.

See the [Rust supply-chain guidance](../../../../../../../universal/docs/vowen/agents.md/rust-members.md)
for the other lockfile, action pin, checksum, and publish controls.
