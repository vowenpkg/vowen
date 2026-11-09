# Vowen architecture

Vowen is an opinionated development toolkit distributed as a standalone CLI and MCP server. Its source lives in `src/`, while `pnpm run build` emits compiled entrypoints and runtime catalog assets into `dist/`. Dependencies used by the tools are bundled into the distribution; consumers do not install Vowen's development dependencies.

`catalog/manifest.json` defines each selection, output path, and dependency. `catalog/lifecycle.json` records availability and validation state. `src/vowen/plan.mjs` resolves dependencies and previews every file before writes. When installed into a target repository, selected outputs remain project-owned and editable. `.vowen/` stores per-repository choices and snapshots; generated state stays local.

`src/vowen/context.mjs` resolves universal outputs with explicit, repository-relative language profiles and conditions. `vowen contexts` and MCP `discover_contexts` read package markers and declared workspaces without changing config. They detect JavaScript/npm, Rust/Cargo, Go, and CMake/Meson C++ contexts, report nested Git repositories, and leave an ambiguous repository shape unknown. Detection does not select or apply assets. Multiple language profiles may share one path; duplicate path/profile pairs are rejected.

`catalog/utilities/` contains reusable functions and their internal helpers. `catalog/packages/` contains exact-name package replacements used by the temporary bundler workspace. `test/utilities/` and `test/packages/` hold their respective suites, fixtures, and test inventories. `catalog/cli/prim/` is Vowen's primordial audit and migration CLI. Standalone codemods live under `catalog/codemods/`.

The package manifest keeps each original dependency name as a lookup key and an explicit local directory. Build tooling creates a temporary `node_modules` layout for selected replacements, then removes it after the build. It does not publish those packages as Vowen dependencies.

`src/vowen/daemon.mjs` provides the shared per-user process, local IPC and cached catalog service. CLI catalog requests and MCP operations use that daemon; it stays alive until explicitly stopped. `src/vowen/mcp/` remains the stdio transport adapter. Usage metadata contains no prompts, paths, source contents or credentials. FNOX is the intended credential authority, but its adapter is not active pending a verified integration contract.
