# Optional Blaze edit loop

This opt-in adds Blaze as a local Rust build and test tool. It pins Blaze
`0.20261027.0`, which ships the Rust nightly dated 2026-10-27. Blaze uses its
own Rust toolchain and ignores `rust-toolchain.toml`.

Merge [`workspace-metadata.toml`](workspace-metadata.toml) into the existing
workspace root `Cargo.toml`; do not replace the manifest. Then run
`blaze lock` and commit the resulting `blaze.lock` with the manifest change.
Install the matching Blaze release with:

```sh
curl -fsSL https://ix.dev/blaze | sh -s -- --version 0.20261027.0
```

Use `blaze check` and `blaze test` for the local edit loop. Keep the project's
normal `cargo check` and `cargo test` jobs in CI; they remain the final build
and test result. Blaze supports macOS Apple silicon and Linux, and its own
documentation lists current compatibility limits.
