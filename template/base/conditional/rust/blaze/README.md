# Optional Blaze edit loop

This opt-in adds Blaze as a local Rust build and test tool. It pins Blaze
`0.20261027.0`, which ships the Rust nightly dated 2026-10-27. Blaze uses its
own Rust toolchain and ignores `rust-toolchain.toml`; it does not meet the
stable-only Rust toolchain policy. Keep it disabled for stable-only members.

Merge [`workspace-metadata.toml`](workspace-metadata.toml) into the existing
workspace root `Cargo.toml`; do not replace the manifest. Then run
`blaze lock` and commit the resulting `blaze.lock` with the manifest change.
Install the matching Blaze release with:

```sh
curl -fsSL https://ix.dev/blaze | sh -s -- --version 0.20261027.0
```

Use `blaze check` and `blaze test` only when that member explicitly accepts
Blaze's embedded nightly. Stable-only members use the pinned Cargo toolchain for
local builds and CI. Re-enable this integration only after Blaze publishes a
stable-compatible toolchain mode. Check Blaze's own documentation for its
current platform and compiler compatibility limits.
