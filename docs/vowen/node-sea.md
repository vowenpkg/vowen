# Node Single Executable Applications

Use Node.js `v27.0.0-alpha.0.2.0` for Vowen's Node SEA builds, including production builds. This release notarizes `bin/node` in macOS tarballs. That helps the macOS build and sign flow. See the [Node.js 27.0.0-alpha.0.2.0 release notes](https://nodejs.org/en/blog/release/v27.0.0-alpha.0.2.0).

Build SEA files with Node's built-in `--build-sea` flow. Do not add a separate blob injector. The base Node binary's signature does not carry over to the new binary. Sign and notarize the final SEA after you build it. A notarized base binary is not a notarized final app.

This release says alpha, but Vowen SEA builds use it in production as asked. Pin the runtime to `v27.0.0-alpha.0.2.0` so builds stay the same. Test supported features on the real packaged binary.

Node's [SEA documentation](https://nodejs.org/docs/v27.0.0-alpha.0.2.0/api/single-executable-applications.html) explains the built-in flow and signing rules for each OS.
