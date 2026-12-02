# Vowen PURL Guard

Vowen PURL Guard is the local package-download gate used by Vowen setup. It
starts a small HTTPS-intercepting proxy, checks recognized package archives
against Socket's public PURL malware API, and forwards downloads with the
original package manager. The package-manager shims are the supported entry
point; running a package manager directly bypasses these checks.

## Package managers and ecosystems

| Commands                   | Registry ecosystem | PURL type |
| -------------------------- | ------------------ | --------- |
| `npm`, `pnpm`, `yarn`      | npm                | `npm`     |
| `pip`, `pip3`, `uv`        | Python             | `pypi`    |
| `cargo`                    | Rust crates        | `cargo`   |
| `go`                       | Go modules         | `golang`  |
| `mvn`, `gradle`            | Maven              | `maven`   |
| `gem`, `bundle`, `bundler` | RubyGems           | `gem`     |
| `nuget`, `dotnet`          | NuGet              | `nuget`   |

The proxy identifies exact versions from package archive URLs on the public
registries used by these tools. It checks package downloads, not lockfiles or
arbitrary network traffic. Requests to unrelated hosts pass through unchanged;
an unrecognized archive path on a recognized registry fails closed.

## Runtime behavior

- Setup writes a local CA and per-user trust bundle, then configures package
  managers to use the proxy and trust that CA. Java tooling receives a
  temporary trust store and proxy options.
- `SOCKET_API_KEY` and `SOCKET_API_TOKEN` are used only for PURL API requests
  and are removed from the package-manager child environment.
- HTTP and HTTPS upstream CONNECT proxies are supported. SOCKS proxies are not
  supported and fail during startup.
- Cacheable PURL verdicts are held in memory for one minute, capped at 2,000
  entries. Incomplete or failed API responses are not cached and block the
  package download.

## Build and tests

```sh
cargo test --locked --all-targets
cargo clippy --locked --all-targets -- -D warnings
cargo build --locked --release
```

The GitHub Action publishes eight platform archives to GHCR. The package must
be publicly pullable because the Action installer downloads artifacts without
requiring each adopting repository to configure a GHCR credential.
