# Vowen architecture

Vowen is a copy-only catalog and build tool. Users choose utilities, package replacements, actions, settings, and hooks. Vowen copies selected files into a target repository and leaves those copies editable there.

`catalog/manifest.json` defines each selection, output path, and dependency. `catalog/lifecycle.json` records availability and validation state. `src/vowen/plan.mjs` resolves dependencies and previews every file before writes. `.vowen/` stores per-repository choices and snapshots; generated state stays local.

`catalog/utilities/` contains reusable functions and their internal helpers. `catalog/packages/` contains exact-name package replacements used by the temporary bundler workspace. `test/utilities/` and `test/packages/` hold their respective suites, fixtures, and test inventories. `catalog/cli/prim/` is Vowen's primordial audit and migration CLI. Standalone codemods live under `catalog/codemods/`.

The package manifest keeps each original dependency name as a lookup key and an explicit local directory. Build tooling creates a temporary `node_modules` layout for selected replacements, then removes it after the build. It does not publish those packages as Vowen dependencies.

`src/vowen/mcp/` exposes read-only catalog planning. Applying a plan remains an explicit CLI action. The optional security provider integration is separate from catalog source ownership.
