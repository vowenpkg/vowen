/*
 * @file The vowen's pinned cargo-installed tool versions — ONE canonical
 *   home so the installer (`setup/rust.mts`) and every consumer
 *   (`lint-rust.mts`) read the same pin and cannot drift.
 *
 *   cargo-fixit (crate-ci) is the drop-in replacement for `cargo clippy
 *   --fix` — same fixes, a fraction of the wall clock, because it skips the
 *   full re-check compile between fix rounds. `lint-rust.mts --fix` prefers
 *   it when installed and falls back to clippy's own `--fix` otherwise.
 *
 *   cargo-fixit 0.1.17 published 2026-09-28 and has cleared the 7-day soak.
 *   Installation pins the exact version with `cargo install --locked`.
 */

export const CARGO_FIXIT_VERSION = '0.1.17'

// cargo-llvm-cov (taiki-e) drives the rust coverage lane
// (.vowen/scripts/cover/rust-lane.mts). 0.8.7 published 2026-05-13, far
// outside the 7-day soak window. The Cover CI job installs exactly this
// version with `cargo install cargo-llvm-cov@<pin> --locked`.
export const CARGO_LLVM_COV_VERSION = '0.8.7'
