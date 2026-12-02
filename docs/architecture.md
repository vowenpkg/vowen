# Vowen architecture

Vowen is an opinionated dev toolkit that ships as a standalone CLI and MCP server. Its source lives in `src/`. Running `pnpm run build` writes built entry files and catalog assets to `dist/`. Tool deps are bundled into `dist/`. Your project does not install Vowen's dev deps.

`src/vowen/catalog/manifest.json` lists each pick, output path, and dep. `src/vowen/catalog/lifecycle.json` tracks readiness and check state. `src/vowen/plan.mts` resolves deps and previews every file before writes. Once added to a repo, your copied files belong to that project and can be edited. `.vowen/` holds per-repo picks and snapshots. Built state stays local.

`src/vowen/context.mts` resolves shared outputs using repo-relative language profiles and rules. `vowen contexts` and MCP `discover_contexts` read package files and workspace roots without changing config. They find JavaScript/npm, Rust/Cargo, Go, and CMake/Meson C++ setups. They also report nested Git repos and leave unclear repo shapes marked unknown. Finding a context does not pick or apply assets. One path can hold many language profiles, but duplicate path/profile pairs fail.

`packages/pasta/src/` holds reusable functions and their helpers. `packages/pasta/packages/` holds exact-name package drop-ins for the temp bundler workspace. `test/pasta/` and `test/packages/` hold their test suites, fixtures, and lists. `packages/prim/` is Vowen's primordial audit and migration CLI. Standalone codemods live under `packages/pasta/codemods/`.

The package manifest maps each old dep name to a local folder. Build tools set up a temp `node_modules` folder for picked drop-ins, then delete it after the build. Vowen does not ship those packages as its own deps.

`src/vowen/daemon.mts` runs the shared per-user process, local IPC, and cached catalog service. CLI catalog calls and MCP calls use that daemon. It stays up until you stop it. `src/vowen/mcp/` is the stdio transport adapter. Usage logs hold no prompts, paths, source code, or credentials. Fnox stores credentials in your OS keychain and passes picked credentials to child processes.
