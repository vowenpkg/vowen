# Terminal interfaces

For TypeScript terminal interfaces, use [OpenTUI](https://opentui.com/docs/)
with its Solid reconciler. For native Rust TUIs, consider OpenTUI's Rust
workspace described below. Use [Optique](https://optique.dev/) for CLI argument
parsing, validation, and help. Keep task execution shared between the TUI and
CLI so both perform the same operations.

## Dependencies

Pin direct dependencies exactly in the workspace catalog and use `catalog:` in
member manifests. Keep the OpenTUI packages on compatible versions. Check the
selected release's runtime requirements and peer dependencies before installation.

| Package             | Purpose                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| `@opentui/core`     | Terminal rendering, layout, inputs, and native test renderer                   |
| `@opentui/solid`    | Solid reconciler for OpenTUI                                                   |
| `solid-js`          | Signals, derived state, effects, and lifecycle cleanup                         |
| `@opentui/keymap`   | Named commands, key bindings, and scoped input routing                         |
| `@optique/core`     | Typed argument parsers and option validation                                   |
| `@optique/run`      | CLI runner and help output                                                     |
| `@termless/core`    | Terminal-state assertions and SVG snapshots                                    |
| `@termless/xtermjs` | Terminal emulator backend for Termless                                         |
| `node-pty`          | Real pseudo-terminal execution for integration tests                           |
| `@lydell/node-pty`  | Smaller per-platform alternative when it matches the required upstream release |
| `svgo`              | Optimization of generated terminal SVGs                                        |

Import only documented [OpenTUI package entry points](https://opentui.com/docs/reference/package-entrypoints/).
Avoid source-file deep imports; some subpaths are runtime-specific or build-time
only.

For repository tooling, these are development dependencies. For a distributed
CLI, put packages needed at runtime in `dependencies` unless the build bundles
them. Keep capture and optimization tools in `devDependencies`. Let the package
manager resolve native platform packages and other transitive dependencies.
Use the Solid reconciler instead of `@opentui/react`; unrelated browser React
dependencies can remain.

## Solid JSX setup across runtimes

Follow the versioned [OpenTUI Solid bindings guide](https://opentui.com/docs/bindings/solid/)
for JSX configuration and runtime setup. `@opentui/solid/preload` is Bun-only:
the Bun source lane configures it through `bunfig.toml`. It is not a renderer
API and does not apply to Rust TUIs.

For Node, compile Solid TSX before running it, using Solid's universal transform
and mapping generated `solid-js` imports to its published JavaScript files as
shown in the guide. OpenTUI documents Node.js 26.4.0 or later with
`--experimental-ffi`. For Node SEA distribution, follow OpenTUI's
[standalone executable procedure](https://opentui.com/docs/reference/standalone-executables/):
bundle the already-transformed app as Node-targeted ESM, include and extract the
required native and worker assets, and set `OTUI_ASSET_ROOT` before OpenTUI loads.
That SEA procedure uses Bun as a bundler; it does not depend on Bun's Solid
preload or runtime-plugin system. Smoke-test the finished executable outside
the repository.

Use the Solid guide's [related references](https://opentui.com/docs/bindings/solid/#next)
when implementing an app: [component availability and registration](https://opentui.com/docs/components/),
[focus, pointer, and selection behavior](https://opentui.com/docs/core-concepts/interaction/),
[animation scheduling and ownership](https://opentui.com/docs/application-apis/animation/),
[Solid keymap bindings](https://opentui.com/docs/keymap/solid/), and
[public package entry points](https://opentui.com/docs/reference/package-entrypoints/).
Check [runtime and platform support](https://opentui.com/docs/getting-started/runtime-support/)
before choosing targets, [deployment guidance](https://opentui.com/docs/ship/deploy/)
when selecting a distribution format, and [troubleshooting](https://opentui.com/docs/test-and-debug/troubleshooting/)
for runtime, native-loading, or terminal failures. The [React bindings](https://opentui.com/docs/bindings/react/)
page is useful for comparing lifecycle models; prefer Solid for this project.

## Rust TUI applications

[OpenTUI's Rust workspace](https://github.com/anomalyco/opentui/tree/main/packages/rust)
provides a Rust framework over the same native renderer as `@opentui/core`.
Its `opentui` crate includes an event loop, focus and input handling, widgets,
terminal restoration, PTY-backed terminal views, and a test renderer that can
run without an interactive terminal. `opentui-ssh` provides an SSH session
integration. The [OpenCode native preview](https://github.com/simonklee/opencode-native-preview)
is a concrete example: it replaces the client TUI with a Rust app while keeping
the TypeScript server and explicitly documenting which TypeScript TUI plugins
do not run in the native client.

Treat this as a native-library integration, not a drop-in crates.io dependency.
The Rust crates are currently unpublished (`publish = false`). Pin a Git
dependency to the exact OpenTUI revision or use a local checkout. Build the
matching native library first; a Git dependency does not build it. Set
`OPENTUI_LIB_DIR` to the absolute directory containing the target library when
it is outside the checkout's default location, and keep the Rust bindings,
generated ABI header, and native artifact on the same revision. The default
`static` feature links statically on Linux and macOS; Windows still needs
`opentui.dll` beside the executable. Check the upstream platform matrix and
native build requirements before promising a target.

Build the native library before running the Rust workspace's Cargo tests. Use
its terminal-free test support for widget and event behavior, then exercise the
real terminal path on each supported OS. Keep CLI help, JSON output, and
noninteractive execution independent of terminal initialization.

For OpenCode-specific native plugins, use the matching
[`opencode-plugin-abi`](https://github.com/anomalyco/opencode/blob/oc-rust/packages/cli-rs/crates/plugin-abi/README.md)
revision instead of treating the OpenTUI framework as a plugin SDK. That ABI is
host-specific, loaded as a `cdylib`, and currently supports Linux and macOS;
the OpenCode host does not load those plugins on Windows. Keep plugin ABI
compatibility and standalone TUI framework choices as separate decisions.

### Smaller PTY distribution

Consider [`@lydell/node-pty`](https://www.npmjs.com/package/@lydell/node-pty)
instead of `node-pty` when its upstream base matches the version required by the
project. It repackages the official release into optional platform packages, so
the package manager can install only the current platform's files. It has no
source-build fallback; retain official `node-pty` for unsupported platforms.
See the [distribution design](https://github.com/lydell/node-pty#readme).

Verified on 2026-11-10: both packages publish `1.2.0-beta.18`. The alternative's
[build manifest](https://github.com/lydell/node-pty/blob/8f6365d4ed39d44d0ab92cfa041bfed48703b347/package.json)
pins official `node-pty` to that exact version. Official `latest` is `1.1.0`,
while its `beta` tag and the alternative's `latest` tag are `1.2.0-beta.18`.
Compare the required release and upstream base, not just the `latest` tags.

Recheck parity and platform coverage on upgrades. Pin the chosen package exactly,
verify consumer imports and peer requirements, and run the same PTY and Termless
integration tests before replacing it. Install one implementation unless a
consumer explicitly requires both.

## Implementation

- Use Solid signals and derived state to update individual controls. Preserve
  selection, focus, scroll position, and control identity across text updates.
- Read the [Solid adapter documentation](https://github.com/anomalyco/opentui/tree/main/packages/solid)
  for the pinned version. JSX needs the Solid transform. Native `.mts` execution
  does not transform JSX, so use the adapter's supported non-JSX APIs when needed.
- Match the adapter's reactive Solid runtime. Under Node, verify that module
  resolution does not select Solid's server implementation for client effects.
  For OpenTUI Solid, use [`@opentui/keymap/solid`](https://opentui.com/docs/keymap/solid/)
  with an OpenTUI host from `@opentui/keymap/opentui`. Keep the keymap instance
  stable in `KeymapProvider`, register scoped commands with `useBindings()`, and
  use `useKeymapSelector()` for reactive keymap state. This adapter is specific
  to OpenTUI Solid; it is not the browser/HTML host. Test the adapter against
  the same Solid runtime.
- Register named commands once per active input scope. A dropdown owns its keys
  while open; Enter must not also activate the task underneath it.
- Dispose key bindings, effects, timers, and the renderer when exiting. Restore
  terminal state on cancellation and errors.
- Use static imports for unconditional dependencies. For conditional loading,
  use synchronous `require()` through `createRequire` in ESM, not dynamic import.
- Define options, defaults, conflicts, and descriptions with Optique. Derive
  help from that grammar. Preserve the shared runner's side-effect-free help,
  `--describe`, and JSON contract when integrating it.
- Keep noninteractive and JSON execution usable without a TUI. Do not initialize
  a native renderer merely to show help or return machine-readable results.

## Presentation and interaction

- Show the tool name and version, then a blank line before the content. Indent
  usage examples and align option descriptions in a common column.
- Show public `pnpm run <script>` commands instead of internal Node script paths.
  Put flags directly after the script name. Test argument forwarding, including
  any supported legacy `--` separator, through the real package-manager command.
- Keep task choices and essential controls visible. Let details scroll. Detect
  terminal dimensions and respond to resizing without moving focus unexpectedly.
- Use one concise keyboard legend. Distinguish task navigation from detail
  scrolling and avoid repeating the same instruction.
- Use blue for neutral information, green for success, yellow for attention,
  red for errors, and desaturated gray for disabled actions. Optional tasks may
  use a separate accent, but optional is not a success or error state.
- Pair color with meaning. Compact status dots may expand to a short label on
  highlight. Use shared Unicode-aware console helpers for info, caution, failure,
  and success, with readable fallbacks when Unicode is unavailable.
- Disabled actions may receive highlight to explain why they are unavailable,
  such as “macOS only.” They cannot activate or expand and have no expand marker.
- Keep language selection in the header with the language code and full language
  names in the dropdown. Preserve unchanged characters in split-flap transitions.
- Make decorative animation interruptible and optional. Use a project-prefixed
  animation environment setting, accepting case-insensitive `0/1`, `no/yes`,
  `n/y`, and `false/true`. Disable animation in deterministic captures. Essential
  information must remain available without animation.

## Tests and review gallery

- Export pure helpers and test behavior. Mirror source paths under the test tier.
- Use the native test renderer for input and lifecycle tests. Use Termless for
  terminal cells, wrapping, focus, and SVG snapshots instead of relying only on
  substring assertions against flattened output.
- Exercise the actual CLI through `node-pty`, including help, invalid arguments,
  noninteractive output, resizing, narrow terminals, disabled actions, and exit.
- Cover language changes, dropdown cancellation, unchanged animation cells,
  interrupted transitions, animation opt-out, and timer cleanup.
- Provide `snapshot:update` through the test runner's `--update` or `-u` support.
  Review changed images before accepting snapshots.
- Capture at explicit terminal dimensions. Crop unused image height to rendered
  content while retaining deliberate padding and the cursor/input area.
- Optimize generated SVGs with pinned `svgo`. Use `convertPathData`, including
  its `floatPrecision` option, for path-heavy assets. Compare rendered output
  before reducing precision; terminal text SVGs may see smaller savings.
- Generate a portless HTML gallery from the same SVG captures used by tests.
  Include commands, option screens, status variants, terminal sizes, and
  language states.
- Never capture or rasterize PNG files in CI (no headless Chromium or PNG
  rendering for HTML reports or CLI galleries). HTML reports must reuse the
  existing SVGs already generated by Termless and `node-pty` tests so CI stays
  fast and lightweight.
- Share review images with [`gh --attach`](github-attachments.md) only locally
  on demand. Keep PR-only captures out of version control; committed test
  snapshots remain SVG test assets.

See also [self-describing scripts](self-describing-scripts.md) and
[UI layout](ui-layout-does-the-explaining.md).
