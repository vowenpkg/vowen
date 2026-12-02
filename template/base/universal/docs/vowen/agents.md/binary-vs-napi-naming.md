# Artifact identity and ecosystem names

An artifact identity records its optional logical name, optional implementation
language, artifact kind, and optional platform. Registry scopes, entry subpaths,
and physical filename extensions are separate fields.

The shared contract lives in `.vowen/scripts/naming/artifact.mts`.
The `platform-tails-match-naming-domain.mts` check applies it to npm manifests
and verifies payload kinds and platform engine fields.

## npm names

Use dots between semantic axes:
`@<scope>/[<name>.][<language>.]<kind>[.<platform>]`.
Hyphens remain inside logical names and canonical platform triplets.
A language requires a logical name. Accepted languages are `c`, `cpp`, `go`, `js`, `rs`, and `ts`.

| Kind        | Canonical example                    | Platform grammar |
| ----------- | ------------------------------------ | ---------------- |
| WebAssembly | `@scope/acorn.rs.wasm`               | None             |
| NAPI addon  | `@scope/acorn.rs.node.linux-x64-gnu` | NAPI target      |
| Executable  | `@scope/acorn.rs.exe.win32-x64`      | pack-app target  |

A family package can omit its platform, such as `@scope/acorn.rs.node`.
A target-only package can omit its name and language, such as
`@pnpm/exe.linux-x64`.

The entry in `@pnpm/exe.linux-x64/pnpm` is `pnpm`.
It is not part of the package name or platform.
The same entry works with `linux-x64-musl`, `linux-arm64`, and
`linux-arm64-musl` package targets.

- Executable targets use `.vowen/scripts/util/pack-app-triplets.mts`:
  `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-arm64-musl`, `linux-x64`,
  `linux-x64-musl`, `win32-arm64`, and `win32-x64`.
- NAPI targets use `.vowen/scripts/util/napi-targets.mts`. Linux ABI tails use
  `-gnu` or `-musl`; Windows uses `-msvc`; Darwin has no ABI tail.
- WebAssembly names have no platform tail.
- A `.node` package cannot advertise an executable payload. An `.exe` package
  cannot advertise a NAPI payload. A `.wasm` package cannot advertise either.
- Physical Windows executables retain `.exe`. That filename extension does not
  determine the npm package name.

The [pnpm target contract](https://pnpm.io/cli/pack-app#supported-targets)
keeps glibc unsuffixed and uses `-musl` only for Linux.

## Cargo bindings

Cargo names and dotted artifact names are different fields.
Declare the Cargo package name and Rust crate name explicitly for each Rust
artifact family. Never derive either by replacing dots.

For example, a family can bind `acorn.rs.wasm` to Cargo package
`acorn-rs-wasm` and Rust crate `acorn_rs_wasm`.
The shared validator checks identifier grammar and rejects conflicting family,
package, and crate bindings. Cargo package collision checks treat hyphens and
underscores as equivalent. Platform variants and output kinds can share one Rust family binding.

The vowen uses lowercase ASCII Cargo names. Package names start with a letter,
contain letters, digits, hyphens or underscores, and contain at most 64
characters. Crate names use letters, digits and underscores and start with a
letter. Registry availability and toolchain validation remain separate checks.

Cargo does not accept dots in package names. Its library target normally
replaces package-name hyphens with underscores.
See the [Cargo manifest](https://doc.rust-lang.org/cargo/reference/manifest.html)
and [target rules](https://doc.rust-lang.org/cargo/reference/cargo-targets.html).

## Bundles and distribution

A toolchain archive is a bundle, not an executable package.
Perry's public GHCR package uses `public/perry`. It publishes a `build-<input-hash>` OCI index and immutable `build-<input-hash>-<target>` manifests. Each archive contains multiple files and does not acquire an `.exe` npm identity.

GHCR package names, immutable tags, GitHub release asset names, and staged
filenames retain their own transport contracts. Adapters must validate their
binding to the logical identity instead of inferring identity from a suffix.
