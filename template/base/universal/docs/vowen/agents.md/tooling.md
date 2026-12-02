# Tooling

The CLAUDE.md `### Tooling` section is the short list. This file is the full set of rules and their rationale.

## Package manager

`pnpm`. Run scripts via `pnpm run foo --flag`, never `foo:bar`. After `package.json` edits, `pnpm install`.

## External binaries: mise and packslip

Use [mise](https://mise.jdx.dev/dev-tools/backends/) for development tools. Prefer its [packslip backend](https://mise.jdx.dev/dev-tools/backends/packslip.html) when the publisher supplies signed release manifests. [Packslip](https://github.com/jdx/packslip) checks release identity and artifact digests; it is not a general NuGet client. Pin versions and trusted signer identities, retain verification, and apply the repository's update gates.

The mise `dotnet:` backend installs .NET command-line tools, not arbitrary native libraries from NuGet. Its [HTTP backend](https://mise.jdx.dev/dev-tools/backends/http.html) supports explicit archive URLs and checksums, but repository-specific asset extraction and repacking still need a build script.

For bundled libraries such as ConPTY, keep exact versions, upstream URLs, archive and extracted-file hashes, architecture mappings, and licenses in the repository's external-asset metadata. Update related DLLs and executables together through `pnpm run update`. Builds and consumer installs use pinned assets without discovering newer versions. A locally generated hash detects changes; it does not establish publisher identity. Packslip release verification also does not replace Windows Authenticode signing.

## No `npx` / `dlx` / `<pm> exec`

NEVER put a bare `--` between the script and its flags: write `pnpm run npm:approve --yes`. pnpm forwards the bare `--` to the script, where `parseArgs` lands the flags in `values["--"]` and drops them silently, and `runMain` refuses the run outright. Enforced by `.vowen/scripts/check/pnpm-run-flags-have-no-bare-dash.mts`.

When `pnpm run <task>:<flag>` exists, use it instead of passing the matching `--<flag>` to the base task. Use `pnpm run check` as the check umbrella. The `use-package-json-scripts-guard` enforces this rule.

NEVER use `npx`, `pnx` (pnpm's own `dlx` alias, <https://pnpm.io/cli/pnx>), `pnpm dlx`, `yarn dlx`, `bunx`, `bun x`, `npm|pnpm|yarn|bun create <name>`, NOR `pnpm`/`npm`/`yarn exec`. Run `node_modules/.bin/<tool>` or `pnpm run <script>`. Enforced by `.claude/hooks/vowen/no-pm-exec-guard/`; bypass `Allow pm-exec bypass`.

## No `--experimental-strip-types`

NEVER pass `--experimental-strip-types` to `node`. Runners are `.mts` executed by a Node version that strips types natively, or via the repo's own toolchain. The experimental flag changes parsing/semantics and is forbidden (`.claude/hooks/vowen/no-strip-types-guard/`).

## No `tsx` / `ts-node`, no `corepack`, no `cd <subpkg> && pnpm`

Three adjacent verboten shapes, each with its own guard:

- **`tsx` / `ts-node`.** Blocked whether run as a binary (`tsx foo.mts`, `ts-node script.mts`) or as a Node loader (`node --import tsx`, `node --loader tsx`, `node --require ts-node/register`). The `.node-version` Node strips TypeScript types natively, so a loader adds a dependency, a startup cost, and a second TS-execution semantics that drifts from production Node. Enforced by `.claude/hooks/vowen/no-tsx-guard/`.
- **corepack.** `corepack enable` / `corepack prepare` / `corepack use` / `corepack install` are blocked; `corepack --version`/`--help`/`disable` provision nothing and are left alone. The vowen pins pnpm in `external-tools.json` and installs it via download + Subresource-Integrity; corepack instead fetches a package manager from the registry at activation time, outside that gate. Enforced by `.claude/hooks/vowen/no-corepack-guard/`.
- **`cd <subpkg> && pnpm ...`.** Running a package manager from a workspace subpackage resolves against that package's local view (missing workspace-root config, hoisted bins, the lockfile's graph) and leaves the persistent Bash cwd parked there for every later command. Use `pnpm --filter <pkg> <script>` from the root instead. Enforced by `.claude/hooks/vowen/operate-from-repo-root-guard/` (bypass `Allow repo-root bypass`); it is narrow enough to leave a bare `cd` alone, a worktree path, or a sibling-repo escape.

A `pnpm --filter <name> ...` that matches zero packages exits 0 with "No projects matched the filters", a silent no-op that has false-greened a build twice on a typo'd package name. `.claude/hooks/vowen/pnpm-filter-zero-match-nudge/` nudges (never blocks) when that string appears in the tool output, suggesting `pnpm ls --filter <name> --depth -1` to verify the name.

## Never pipe install/check/test/build to `tail`/`head`

Piping `pnpm install`/`check`/`test`/`build` output to `tail` or `head` can hide warnings and failures. Let the full output through (`.claude/hooks/vowen/no-tail-install-out-guard/`).

## Search: `fff` MCP, not `ripgrep` / `grep`

For file + content search in a git-indexed tree, reach for the **fff** MCP tools (`ffgrep` content search, `fffind` path search, `fff-multi-grep`) before `ripgrep` / `grep` / `rg`. fff (`.mcp.json` → `fff-mcp`, a resident Rust index installed by `tools` + pinned in `external-tools.json`) keeps the index + file cache warm for the whole session, sub-10ms queries vs 3-9s per ripgrep spawn on a large tree, and ranks definitions first with frecency + git-aware annotations, so the agent lands on the right code in fewer roundtrips and less context. `ripgrep` / `grep` stay fine for one-off shell use and inside scripts; this rule is about the agent's interactive search loop. Ask the agent to "use fff" if a session's client didn't auto-pick the tools.

## Structural search and codemods: `ast-grep`

Use `ast-grep` (also shimmed as `sg`) for syntax-aware search, structural lint rules, and multi-file AST rewrites. Vowen pins `ast-grep` in `.vowen/scripts/setup/external-tools.json` and installs it via `.vowen/scripts/setup/ast-grep.mts` and `.vowen/scripts/setup/tools.mts`. Keep `sgconfig.yml` at the repository root and store rules, utilities, and rule tests under `.config/ast-grep/`. Validate rule structure with `.vowen/scripts/check/ast-grep-config-is-valid.mts` and run `ast-grep test` before applying rewrites with `ast-grep scan --update-all`. See the [ast-grep guide](../development/ast-grep.md).

A Python project uses [`uv`](https://docs.astral.sh/uv/) (Astral), pinned in `external-tools.json` (currently `0.12.10`). uv is the Python analog of the vowen's pnpm model: a hash-verified `uv.lock` plus an `exclude-newer` soak. The dev shortcut for one-off CLI tools stays `pipx install <pkg>==<ver>` (pinned). Never bare `pip`/`pip3` (`.claude/hooks/vowen/prefer-pipx-over-pip-guard/`).

A project opts into uv with a `[tool.uv]` table in `pyproject.toml`. Such a project MUST commit a `uv.lock` and pin the soak; `.vowen/scripts/check/uv-lockfiles-are-current.mts` (in `check --all`) fails otherwise. Both the check and any future guard read `.claude/hooks/vowen/shared/uv-config.mts`.

- **Lockfile.** `uv lock` writes `uv.lock` with per-dependency hashes; uv verifies them on install, so no separate `--require-hashes`. Commit it like `pnpm-lock.yaml`.
- **Reproducible CI.** `uv sync --locked` installs strictly from the lock and errors if it's stale (the `--frozen-lockfile` analog). `uv sync --frozen` skips the staleness check. `uv lock --check` asserts the lock is current with no side effects.
- **Soak.** Pin `[tool.uv] exclude-newer` to the 7-day window (the `minimumReleaseAge` analog). uv then refuses any package published more recently, blocking freshly-published malware:

```toml
[tool.uv]
exclude-newer = "7d"
```

`exclude-newer` takes a rolling duration, not a frozen date - "7d" means "at
lock time, exclude anything published in the last 7 days," re-evaluated on
every `uv lock` regen. This mirrors pnpm's `minimumReleaseAge` and is derived
from the same `SOAK_DAYS` constant (`.vowen/scripts/constants/soak.mts`) via
`UV_EXCLUDE_NEWER_SOAK`. A frozen absolute date is a one-time ceiling that
silently stops enforcing the soak the moment a fix ships past it - never use
one here.

- **Malware scan (optional).** `UV_MALWARE_CHECK=1` makes `uv sync` run a lightweight OSV scan of the lockfile.

uv is pre-1.0 (`0.x`), adopted as a noted exception to the stable-1.0+ rule because it is de-facto stable, Astral-backed, Apache-2.0 / MIT, and ships as a single static binary. It replaces the unpinned `pip3 install --break-system-packages` pattern in Dockerfiles, which has no lockfile or soak.

## zsh does not word-split

The vowen's interactive shell is zsh, and zsh does NOT word-split an unquoted
parameter expansion (no `SH_WORD_SPLIT`). A variable built as a space-joined
list passes as a single argument:

```bash
files=$(find test -name '*.test.mts' | tr '\n' ' ')
vitest run $files            # zsh: ONE argument, matches nothing
```

Paired with a tool that exits 0 on zero
matches (`vitest` `passWithNoTests`, `rg -l`, `xargs -r`), the failure is
invisible: the command "succeeds" having done nothing. Pass a list through
one of the forms zsh actually splits: command substitution
(`vitest run $(cat /tmp/list)`), forced splitting (`vitest run ${=files}`),
or a pipe into `xargs`. `.claude/hooks/vowen/zsh-word-split-guard/` BLOCKS when
a Bash command both builds a list-shaped variable and later expands it unquoted
as a standalone argument; bypass with `Allow zsh-word-split bypass`. It blocks
rather than advises because an EMPTY list drops the argument entirely, so the
tool falls back to its default input: `rg -c pat $files` with `files` unset
scans the whole tree and answers confidently about the wrong thing.

## ripgrep: `-r` never clusters

rg's `-r` (`--replace`) takes a value, so inside a short-flag cluster it consumes the REST of the cluster as the replacement text: `rg -rln <pattern>` parses as `rg --replace 'ln' <pattern>`. Every match is rewritten to the literal text `ln` instead of listing files with line numbers, and the command still exits 0, so the corruption is easy to miss. Spell `-r` separately (`rg -l -n`), use long flags, or pass `--replace '<text>'` only when a replacement is meant. `-r` last in a cluster (`-lnr <text>`) and standalone `-r <text>` read the next argument as the replacement and are fine. BLOCKED by `.claude/hooks/vowen/rg-replace-flag-guard/`, bypass slug `rg-replace-cluster`.

## Reserved `scripts/` dir names

Script tiers are `.vowen/scripts/` + `scripts/repo/`; name any other dir for its job, never a build/output concept (`build`, `dist`, `node_modules`, `coverage`, `cache`). Bypass `Allow reserved-script-dir bypass` (`.claude/hooks/vowen/reserved-script-dir-guard/`).

## CDN allowlist

A `curl`/`wget`/`fetch` to an off-allowlist host is blocked. Fetch only from approved public package registries / CDNs (`.claude/hooks/vowen/shared/fetch-allowlist.mts` seed; public hosts only, NEVER an internal `*.svc.cluster.local`). Bypass `Allow fetch-allowlist bypass` (`.claude/hooks/vowen/fetch-allowlist-is-respected-at-edit/`).

## Package-manager auto-update OFF

Every package manager the vowen uses for tooling (`brew`/`choco`/`winget`/`scoop`/`npm`/`pnpm`) must have auto-update disabled, so an invocation can't change a tool version mid-task or pull an unsoaked package. Knobs set by `setup-security-tools`, audited in `check --all`, enforced at invocation. Bypass `Allow package-manager-auto-update bypass` (or `Allow <name> auto-update bypass` per manager) (`.claude/hooks/vowen/package-manager-auto-update-is-disabled-at-edit/`).

## Homebrew supply-chain hardening (macOS)

Homebrew 7.0.0 provides enrolled-Brewfile vulnerability scanning and the vowen supply-chain floor. The vowen requires tap trust and cask checksums. A `brew` below 7.0.0 or with a knob unset is blocked at invocation (`.claude/hooks/vowen/brew-supply-chain-is-hardened-at-edit/`), audited in `check --all` (`.vowen/scripts/check/brew-supply-chain-is-hardened-at-commit.mts`), and set by `setup-security-tools` (persists both knobs into the managed shell-rc block). All three read `.claude/hooks/vowen/shared/brew-supply-chain.mts`. The explicit `pnpm run security` command scans an enrolled `.config/repo/Brewfile` and its formula dependencies through `brew vulns`.

- **`HOMEBREW_REQUIRE_TAP_TRUST=1`** - refuse to evaluate a third-party tap's code until it is explicitly trusted (`brew trust user/repo`, or `--formula`/`--cask`/`--command` for a single item). Closes the tap-as-RCE surface. Official taps stay trusted by default. See <https://docs.brew.sh/Tap-Trust>.
- **`HOMEBREW_CASK_OPTS="--require-sha"`** - refuse a cask whose download has no pinned checksum (`sha256 :no_check`). See <https://docs.brew.sh/Supply-Chain-Security>.

Both env knobs are silently ignored by an older Homebrew, so the **≥7.0.0 version floor is the real gate**. The guard reads the installed version from `brew --version`; on a machine below the floor every `brew` invocation is blocked until `brew update && brew upgrade` clears it. Bypass `Allow brew-supply-chain bypass`. This is a distinct concern from auto-update (which owns `HOMEBREW_NO_AUTO_UPDATE`): two single-purpose guards on `brew`, one per concern.

## Sparkle GUI-app auto-update OFF (macOS)

macOS GUI apps the vowen uses for tooling that self-update via the [Sparkle](https://sparkle-project.org/) framework (e.g. OrbStack, bundle `dev.kdrag0n.MacVirt`) must have auto-update disabled. A Sparkle install can swap a tool version under a running build or scan, and it rides the app's own update channel outside the soak gate. Set by `setup-security-tools`, audited in `check --all` (`.vowen/scripts/check/sparkle-auto-update-is-disabled.mts`); both read `.claude/hooks/vowen/shared/sparkle-auto-update.mts`. There's no PreToolUse guard: a GUI app self-updates with no Bash invocation to gate, so persist plus audit are the surfaces.

The disable writes two Sparkle prefs into the app's defaults domain, since a user-level `defaults write` overrides the Info.plist default:

```sh
defaults write dev.kdrag0n.MacVirt SUAutomaticallyUpdate -bool false
defaults write dev.kdrag0n.MacVirt SUEnableAutomaticChecks -bool false
```

`SUEnableAutomaticChecks=false` stops the background update check; `SUAutomaticallyUpdate=false` stops silent install of a found update. Add a new Sparkle app by appending to `SPARKLE_APPS` in `.claude/hooks/vowen/shared/sparkle-auto-update.mts` (id, name, bundle-id domain); the persist and audit pick it up automatically.

## Lint/fix scope: modified by default, `--all` for repo-wide sweeps

`pnpm run lint` and `pnpm run fix` default to **modified scope**, only files
git sees as changed (plus `--staged` in pre-commit). A repo-wide autofix
campaign run that way is a **silent no-op on the whole backlog**: the run exits
green having fixed nothing outside your edits (two delegated runs reported
success while fixing zero backlog files). For a full sweep, pass `--all`:
`pnpm run lint --fix --all` (`pnpm run fix --all` forwards it and adds the
doctor). The `template/` tree is OFF the default lint surface everywhere.
In the vowen it only lints under `LINT_DOGFOOD=1`, so a sweep that must
reach canonical sources is `pnpm run lint --fix --all`. Every
scoped `--fix` run now ends with a loud reminder naming the `--all` form
(`fixScopeReminder` in `.vowen/scripts/lint.mts`).

## Docs lead with pnpm

User-facing install commands in fenced code blocks must show the pnpm form first (`pnpm install <pkg>`, `pnpm add <pkg>`). npm / yarn fallbacks are fine but come after, or in a separate block introduced as a fallback. The pre-commit `scanDocsPnpmFirst` scanner emits a warning (not a hard fail) for `.md` / `.mdx` blocks that lead with npm or yarn without a pnpm leader. Suppress per-block with `oxlint-disable-next-line vowen/docs-lead-with-pnpm` (HTML comment above the fence or any line inside it).

## New dependencies + soak

Every new dep added to `package.json` runs a Vowen-score check at edit time. Low-scoring deps block (enforced by `.claude/hooks/vowen/check-new-deps/`). The 7-day `minimumReleaseAge` soak is malware protection. Never add to `pnpm-workspace.yaml` `minimumReleaseAge.exclude[]` (bypass `Allow soak-time bypass`, alias `Allow minimumReleaseAge bypass`, for emergency CVE patches; enforced by `.claude/hooks/vowen/minimum-release-age-guard/`).

Every per-package soak-bypass entry (the `'pkg@1.2.3'` exact-pin form) MUST carry a `# published: YYYY-MM-DD | removable: YYYY-MM-DD` annotation as the LAST comment line above the bullet. `published` is the version's npm publish date; `removable` is `published + 7d` so a periodic cleanup can drop entries that no longer need the bypass (enforced by `.claude/hooks/vowen/soak-exclude-date-guard/` at edit time + `.vowen/scripts/check/soak-excludes-have-dates.mts` at commit time).

**Add a soak-bypass ONLY with the writer, never by hand:** `node .vowen/scripts/soak/bypass.mts <pkg>@<version>`. It fetches the authoritative npm publish date, writes the dated `'name@version'` pin to `pnpm-workspace.yaml` (canonical, since pnpm reads it directly), AND appends the bare-name line to `.npmrc` (for npm >= v12, which matches soak-excludes by NAME or glob only, no `@version`, see [npm/cli#9532](https://github.com/npm/cli/pull/9532)), keeping both package managers in lockstep from one command. `.npmrc` itself is sync-GENERATED (`scripts/repo/gen/npmrc.mts` in the source repo, from the manifest `EXPECTED_RELEASE_AGE_EXCLUDE` + `VOWEN_PACKAGE_PATTERNS`), so the local append is the ephemeral unblock. The durable vowen-wide form is the manifest entry, which the next sync renders into every repo's `.npmrc`.

The vowen's own canonical annotation source (`release-age-annotations.mts`, synced into every member's `.npmrc`) is a second, earlier place the same pin-to-annotation parity must hold. `.claude/hooks/vowen/soak-pin-needs-annotation-guard/` blocks adding a version-pinned entry to `scripts/repo/commit-sync/manifest/workspace.mts` without a matching `{ published, removable }` annotation, catching the mismatch at edit time instead of a later sync crash.

An edit to `package.json`'s dependency blocks or `pnpm-workspace.yaml`'s `catalog`/`overrides`/`minimumReleaseAgeExclude` needs two follow-ups before it lands: regenerate the lockfile (`pnpm i` or `pnpm i --lockfile-only`) so `pnpm install --frozen-lockfile` passes in CI, and update the canonical sources several CI gates derive from. `.claude/hooks/vowen/dep-derived-source-nudge/` (PostToolUse) nudges both at the moment of the edit, since forgetting either trips CI separately in a multi-round-trip trap. A modified or staged `pnpm-lock.yaml` anywhere in the tree after a `git`/`pnpm` command gets the same reminder from `.claude/hooks/vowen/dirty-lockfile-nudge/`: run `pnpm i` to reconcile before committing the pair.

A stale `pnpm-lock.yaml` is regenerable. Reconcile it before a frozen-lockfile CI step or release preparation.
Use `pnpm install --lockfile-only` when only the lockfile needs regeneration.
Use `pnpm i` when the installation also needs reconciliation.
Do not pause for permission or restore the lockfile by hand because it is stale.
Preserve concurrent dependency edits when reconciling it.

Vitest `include` globs must not match `node:test` files. Mismatched runners produce confusing "no test suite found" errors (enforced by `.claude/hooks/vowen/vitest-vs-node-test-guard/`).

## Dependency dedup

No avoidable cross-major duplicate in the install tree. Redirect each package
with a hardened drop-in for the legacy registry scope via
`pnpm-workspace.yaml` `overrides:`. `.vowen/scripts/check/dependencies-are-deduped.mts`
(in `check --all`) fails on either violation; `/vowen:deduping-dependencies`
collapses a found duplicate.

## VS Code auto-run-on-open tasks are never committed

A `.vscode/tasks.json` (or a `*.code-workspace` with an embedded `tasks`
block) declaring `"runOptions": { "runOn": "folderOpen" }` makes VS Code
execute the task the instant the folder opens, with no click and no review:
a known drive-by / supply-chain RCE vector a malicious dependency, PR, or
sync could ship. `.vscode/` is gitignored vowen-wide (only `settings.json`
is re-included), so this is normally unreachable, but `.claude/hooks/vowen/vscode-folder-open-task-guard/`
blocks it as the backstop for an explicitly force-added file and covers the
`*.code-workspace` shape the gitignore doesn't catch.

## Bundler

`rolldown`, NOT `esbuild`. The vowen standardizes on rolldown for direct bundling (see `.config/rolldown/` and the plugins under `template/base/universal/.config/repo/rolldown/`). Transitive esbuild deps (e.g. via vitest) are unavoidable today. The rule is no _new direct_ esbuild use anywhere in the vowen.

### V8 explicit compile hints (`output.postBanner`)

For startup chunks that execute on load (CLI entries, hook dispatchers, lint plugins, hot startup modules), emit V8's explicit compile hint `//# allFunctionsCalledOnLoad` via `output.postBanner`:

```ts
output: {
  postBanner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : ''),
}
```

- **Use `postBanner`, never `banner`**: `postBanner` runs after minification, so the minifier never strips the magic comment (`banner` runs before minification).
- **Scope to startup chunks only**: pass a function checking `chunk.isEntry` or explicit startup chunk names instead of a static string on multi-chunk builds; eagerly compiling unused lazy chunks wastes startup time and memory.
- **Mechanical enforcement**: enforced in both `vowen/rolldown-output-hygiene` (oxlint) and `packages/check/codify/check-rolldown-config.mts` (Code-is-Law).
- **References**: [Rolldown `OutputOptions.postBanner`](https://rolldown.rs/reference/OutputOptions.postBanner#adding-a-v8-compile-hint-to-a-startup-chunk), [Rolldown `Interface.OutputOptions`](https://rolldown.rs/reference/Interface.OutputOptions#adding-a-v8-compile-hint-to-a-startup-chunk), and [rolldown/rolldown#5344](https://github.com/rolldown/rolldown/issues/5344).

## Engine-gate folding (`engine-gate-fold`)

`template/base/conditional/bundles-vendored-deps/.config/rolldown/engine-gate-fold.mts` exports `createEngineGateFoldPlugin`. It precomputes semver-vs-runtime engine gates in bundled (vendored) code from the `engines.node` of the package being built. Vendored deps ship gates like `useNative = node.satisfies('>=16.7.0')` (the `@npmcli/fs` `lib/common/node.js` shape) whose losing branch, usually a polyfill, is dead weight the bundler can't drop because the gate looks dynamic. A package's bundled `dist/exists.js` once crashed at require-time on exactly that vendored gate. <!-- docs-refs-ignore: package-internal paths in other packages/repos -->

- **Statically-safe shapes only, string-literal ranges only**: `satisfies(process.version, 'R')` / `semver.satisfies(process.version, 'R')` and comparator forms `gte|gt|lte|lt(process.version, 'V')` when the callee provably binds to the `semver` package, plus `helper.satisfies('R')` when the callee resolves to a vendored node-version helper module structurally verified to wrap `semver.satisfies(process.version, range)`. Anything dynamic stays untouched.
- **Verdicts are interval math against `engines.node`** (read once at plugin creation; the factory throws without a valid range): engines ⊆ gate-range → literal `true`; provably disjoint → literal `false`; partial overlap → untouched. Unbounded floors are honest: `>=99` under engines `>=18` is a partial overlap, a future node 99 exists in both sets, not a false fold. Provable `false` comes from upper-bounded gates (`lt(process.version, '18.0.0')` under `>=18`) or bounded engines unions (`^18 || ^20` vs `>=99`).
- **The literal lets rolldown DCE drop the dead branch** (and its polyfill imports). Every folded site is logged (module id + gate source + verdict). Silent transforms are banned.
- **Wire it into the repo's `rolldown.config.mts` `plugins`**: `createEngineGateFoldPlugin()` (reads `engines.node` from cwd; pass `{ packageDir }` otherwise). Requires `semver` catalog-pinned in devDependencies and `define-guarded.mts` alongside (it imports its AST helpers). The implementation and its shared `define-guarded.mts` dependency are in the conditional template path above.

## Factory-collision guards (`factory-collision`)

`template/base/conditional/bundles-vendored-deps/.config/rolldown/factory-collision.mts` exports the two factory-collision guards. Re-bundling a file that is itself a bundler output can carry pre-suffixed CJS factory bindings such as `require_node$2`. Rolldown's identifier deconflicter can rename another `require_node` to that existing name in the same emitted scope. The later `var` declaration then replaces the earlier binding, so unrelated code resolves to the wrong module. A CLI's package-install command once rebound an archive package through a colliding `require_lib$10`. A bundled package's `dist/exists.js` also crashed at require time when two `var require_node$2` declarations in one scope caused `node.satisfies` to resolve to a class. <!-- docs-refs-ignore: dist paths inside other repos' bundles -->

Two independent guards; adopt either or both in the repo's `rolldown.config.mts` `plugins`:

- **`createPrebundleRenamePlugin({ prebundlePattern })` is the fix** - the proven build mechanics, generalized. It rewrites `require_*$N` factory names inside files matching `prebundlePattern` to a `$`-free form (`require_lib$36` → `require_lib_v36`) the deconflicter can never generate, and realpath-normalizes resolved ids so symlink aliases cannot enter the graph twice and force the deconflict. Place it FIRST in `plugins` so its `resolveId` hook sees every resolution; custom `resolveId` hooks that hand-compute paths should return `toRealPath(p)` themselves.
- **`createCollisionDetectorPlugin()` is the backstop** - a post-render `generateBundle` check that fails the build when any emitted chunk declares the same `var require_*` binding twice in one scope. Cheap: a regex pass filters chunks that can't collide, only suspects pay for the scope-aware AST scan. Wire it even where the rename plugin isn't adopted. A silent wrong-module rebinding is strictly worse than a red build.
- **Delivery**: both guards and their shared helper are in the conditional `bundles-vendored-deps` template.

## Compile-time defines (`INLINED_*`)

Build-inlined constants use the `process.env.INLINED_*` naming convention (mirrors vowen-cli: `INLINED_VERSION`, `INLINED_NAME`, …). The `INLINED_` prefix flags at a glance that a value is substituted at build time, not read from the real environment at runtime.

Substitution is done by `template/base/universal/.config/repo/rolldown/define-guarded.mts` (`defineGuardedPlugin`), an esbuild-`define`-equivalent that only rewrites _read_ positions: it never touches assignment targets, `delete` / `++` / `--` operands, or dynamic `process.env[expr]` access (so `delete process.env.DEBUG` stays valid, unlike oxc's built-in `define`).

- **Source must use quoted bracket access**: `process.env['INLINED_EXTENSION_VERSION']`. `process.env` is an index-signature type, so TypeScript (TS4111) forbids dot access. The plugin normalizes dot and quoted-bracket access to the same dotted define key, so one `'process.env.INLINED_X'` key matches `process.env.INLINED_X`, `process.env['INLINED_X']`, and `process.env["INLINED_X"]`.
- **Define key is the dotted form**: `defineGuardedPlugin({ 'process.env.INLINED_X': JSON.stringify(value) })`. Values are already-quoted source text (same contract as esbuild / oxc `define`).
- **`magic-string` is the fallback**: `defineGuarded` does its surgical rewrites with MagicString. Rolldown 1.4+ enables native MagicString by default, so the `transform` hook receives a Rust-backed native MagicString on `meta.magicString` automatically (same API, with no JS `toString()`/`generateMap()` round-trip). When `meta.magicString` is absent (for example in non-Rolldown or older hosts), it constructs a JS `magic-string` instance. So `magic-string` stays catalog-pinned (`pnpm-workspace.yaml`) and a member adopting the plugin keeps `"magic-string": "catalog:"` in devDependencies as the fallback path.

## Backward compatibility

FORBIDDEN to maintain. Remove when encountered.

## `packageManager` field

Retired: there is NO `packageManager` field, and corepack is disabled vowen-wide. `.vowen/scripts/sync/package-manager-pins.mts` is the code-as-law: it derives every pin from `external-tools.json`'s `tools.{pnpm,npm}.version`, deletes any legacy `packageManager` it finds, and writes:

- `devEngines.packageManager` accepts npm `>=12.2.3` or pnpm `>=12.30.1`, with `onFail: error` for both entries. pnpm 12.19.0 introduced the v13 lockfile format, and pnpm 12.30.1 adds static `configDependencies` `include: [patchedDependencies]`, `patchedDependencies.unused`, and `fixes: [GHSA-...]` advisory suppression.
- `engines.npm` and `engines.pnpm` use those same minimum ranges. Provisioned tool versions remain pinned in `external-tools.json`.

`pnpm-workspace.yaml` keeps `pmOnFail: warn` as a belt: pnpm's `packageManager` version self-check emits a warning instead of hard-failing, and is moot without the field. pnpm 12 removed `managePackageManagerVersions` (and `confirmModulesPurge` is a CLI/`--config` flag, never a workspace setting); `pmOnFail` subsumes the removed `managePackageManagerVersions`. Integrity needs no field-level hash either: pnpm stores it in `pnpm-lock.yaml`, the integrity source of truth.

Drift is directional. A pin behind a newer `external-tools.json` warns and continues: a sync reconciles it during a rollout window, and hard-failing would block unrelated member PRs. A pin ahead of the source, or otherwise inconsistent, fails. `packageManager` removal and any `devEngines.packageManager` reshape are advisory, never a hard fail. Run the sync after a bump. `.vowen/scripts/external-tools/update.mts --apply` calls it, and `pnpm run update` reaches it through the `update/external-tools.mts` lane; the `package-manager-pins-are-synced` check gates drift in CI.

## Bumping a versioned tool vowen-wide (pnpm, zizmor)

**Entry point: `scripts/repo/sync-vowen.mts`** bumps one tool's pinned version and commits it. Run from the vowen repo:

```bash
node scripts/repo/sync-vowen.mts --pnpm 11.3.0 [--dry-run] [--self]
```

The bump stage (`pipeline-stages.mts#runBump` → `tools/<tool>.mts#applyToRegistry`) downloads every platform binary from upstream, recomputes sha256 ourselves (integrity = binary-download + own-checksum, never trust in upstream-published values), writes vowen-registry's `.config/repo/external-tools.json`, and commits. Tools with a `sourceDir` override (node, npm) write the vowen root instead (`.node-version` / `package.json` engines).

**Propagation is the commit-sync sync, not this script.** external-tools.json is a synced file. After a bump, run the sync to fan it out to every member. The former registry-hosted reconcile / gate / propagate stages (which pinned members to a vowen-registry SHA) were retired with the vowen-registry shared-source model; vowen actions now live in each repo as `.github/actions/vowen/*`, referenced by local `./` path, so there is no cross-repo pin to rewrite. (`--skip-ci-wait` / `--ci-timeout` are vestigial no-ops from the retired gate stage.)

### Soak gate

The bump honors the 7-day `minimumReleaseAge` cooldown via `--soak-days <n>` (default 7). Pulling a same-day release requires explicit bypass. See `bypass-phrases.md` row `Allow soak-time bypass` (alias `Allow minimumReleaseAge bypass`).

## Monorepo internal `engines.node`

Only the workspace root needs `engines.node`. Private (`"private": true`) sub-packages in `packages/*` don't need their own `engines.node` field. The field is dead, drift-prone, and removing it is the cleaner play. Public-published sub-packages, the npm-published ones with no `"private": true`, keep their `engines.node` because external consumers see it.

## Config files in `.config/`

Place tool / test / build configs in `.config/`: `taze.config.mts`, `vitest.config.mts`, `esbuild.config.mts`, `tsconfig.base.json`. That last one is the abstract compiler-options layer, vowen-canonical and byte-identical across the vowen. New abstract configs go in `.config/` by default.

## V8 profiling and deopt verification

For JS/TS repositories, verify V8-sensitive changes using the built-in V8 flags (`node --trace-deopt`, `node --prof` + `node --prof-process`, and `node --prof --log-deopt --log-ic --log-maps`) and keep `@e18e/deopt` catalog-pinned in `devDependencies` (`"@e18e/deopt": "catalog:"`).

Repo root keeps only what _must_ be there: package manifests + lockfile (`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`), the linter / formatter dotfiles whose tools require root placement (`.oxlintrc.json`, `.oxfmtrc.json`, `.npmrc`, `.gitignore`, `.node-version`), and every **concrete** tsconfig (`tsconfig.json`, `tsconfig.check.json`, `tsconfig.dts.json`, `tsconfig.test.json`, etc.; anything with `include`/`exclude`/`files`). Concrete tsconfigs live at the package root so tsc + IDE language-servers discover them natively at cwd. Burying them in `.config/` breaks the lookup. In monorepos the concrete `tsconfig.json` lives at each `packages/<pkg>/`. Concrete configs `extend` `./.config/tsconfig.base.json` (single-repo at root) or `../../.config/tsconfig.base.json` (monorepo per-package).

## Runners are `.mts`, not `.sh`

Every executable script (skill runner, hook handler, repository automation) is TypeScript via `node <file>.mts`. Bash works on macOS/Linux but breaks on Windows. `bash` isn't on Windows PATH by default and `if [ ... ]` / `${VAR:-default}` aren't portable. The repositories run on developer machines (macOS, Linux, Windows, and WSL) and CI (Linux), so cross-platform behavior is required. Use the local process wrapper at `.vowen/scripts/process/child-process.mts` instead of importing `node:child_process`. Use `_shared/scripts/*.mts` for cross-skill helpers when those helpers exist, and `<skill>/run.mts` for skill-specific implementation. Reserve `.sh` for small one-shot snippets with no Windows audience. Keep internal helpers under `scripts/`.

## Soak time

(pnpm-workspace.yaml `minimumReleaseAge`, default 7 days). Never add packages to `minimumReleaseAgeExclude` in CI. Locally, ASK before adding (security control), then add it with `node .vowen/scripts/soak/bypass.mts <pkg>@<version>` (never by hand; see "New dependencies + soak" above for why: it keeps `pnpm-workspace.yaml` and `.npmrc` in lockstep).

## External repo clones

When reviewing or referencing an external GitHub repo (not a vowen member), clone it locally so an agent can read, search, and index it, rather than fetching through the GitHub web API.

### What

Clone to `~/.vowen/_vowen/repo-clones/<org>-<repo>/`, where `<org>-<repo>` is lowercase + dash-cased (e.g. `example-org-example-repo`). Construct the path with Node's `node:os` and `node:path` APIs. Never clone into `~/projects/`. That path is for member checkouts, and sibling-walk tooling could mistake a reference clone for a member repo.

### Why

Agents need a local tree to run `grep`/`read`/index operations efficiently. A standardized path keeps reference clones discoverable across sessions and safely isolated from the vowen-member space.

### How to apply

Clone the smallest practical way, blobless + shallow:

```bash
git clone --depth=1 --single-branch --filter=blob:none <url> <dest>
```

- `--depth=1` - no history.
- `--single-branch` - skip other refs.
- `--filter=blob:none` - blobless partial clone; file blobs fetched lazily on first access, so the initial download is tree-metadata only.

Treeless (`--filter=tree:0`) is smaller but refetches trees on every walk (slow, breaks offline). Blobless is the smallest-practical balance.

This is distinct from a submodule (nested, pinned-in-parent) and a worktree (second working dir of an existing local repo). A reference clone is a standalone checkout.

### Enforcement

`.claude/hooks/vowen/clone-reviewed-repo-nudge/` nudges when reviewing an external repo with no local clone, and when a `git clone` of an external repo omits the smallest-practical flags.

## Every `git clone` is shallow and single-branch

The `--depth=1` (or `--depth 1`) plus `--single-branch` pair above isn't only a reference-clone convention. A bare `git clone <url>` with neither flag downloads full history and every ref, which is almost never the intent for an agent that only needs the current tree. `.claude/hooks/vowen/shallow-clone-guard/` blocks any `git clone` missing either flag (`git clone --help`/`-h` pass through unblocked). Bypass: `Allow shallow-clone bypass`.

## Upstream submodules: always shallow

Every entry in `.gitmodules` MUST set `shallow = true`. Every `git submodule update --init` call (postinstall.mts, CI, manual) MUST pass `--depth 1 --single-branch`. Upstream repos like yarnpkg/berry, oven-sh/bun, rust-lang/cargo are multi-GB with full history. We only ever need the pinned SHA's tree. A non-shallow init can take 30+ minutes and waste GB of disk on every fresh clone. There is no scenario where the vowen needs upstream submodule history.

## Docker runtime (macOS)

Repos with Dockerfile-based cross-builds (vowen-btm's `glibc`/`musl`
node-smol images) need a local Docker engine. On macOS the recommended
runtime is **[OrbStack](https://docs.orbstack.dev/)** ([download](https://orbstack.dev/download)),
a faster, lighter drop-in for Docker Desktop (lower memory, near-instant
start, native `docker` CLI compatibility). macOS-only; Linux dev hosts use
the distro's native Docker/Podman and don't need it. It's a recommended
dev convenience, not a build requirement. CI builds run on Linux runners
with native Docker, so OrbStack only affects local Mac iteration. Repos
that consume it pin it in their own `.config/repo/external-tools.json` (per-repo, not
template) and may wire a `brew install --cask orbstack` onboarding step.

## Local CI runs (`local-ci`)

[`run-local-ci`](https://github.com/redwoodjs/local-ci) (bin: `local-ci`,
formerly published as `@redwoodjs/agent-ci`) runs a repo's GitHub Actions
workflows locally in a Linux container (official runner binary,
bind-mounted deps for near-instant startup, pauses-on-failure for
debugging). Optional, local-dev only; needs a Docker runtime (see above).

**Run it through the repository's verified tool-install path, never raw
`npx`** (the `NEVER npx` rule applies). The install path must download and
verify the pinned package through the configured firewall:

```mts
// Resolve the version from .config/repo/external-tools.json.
// Use the repository's existing verified install and execution scripts.
```

**Limitations** (see the [compatibility
matrix](https://github.com/redwoodjs/local-ci/blob/main/packages/cli/compatibility.md)):
it **skips reusable workflows** (`workflow_call`), has no GH-secret access, no
concurrency groups, and a simplified job-`if` evaluator. The vowen `ci-gates.yml`
is self-contained: its jobs call local `./.github/actions/vowen/*` composite
actions (which local-ci runs), never a cross-repo reusable workflow, so
local-ci runs the full lint / type / test matrix. Repos that adopt it pin
the version in their own `.config/repo/external-tools.json`.

## npm 2FA registry ops

`npm deprecate` / `publish` / `access` / `owner` / `unpublish` / `dist-tag`
require a one-time password from an authenticator, and npm only prompts for
it on an **interactive TTY**. The `!` / headless channel has no TTY, so the
prompt is swallowed and the command dies with `EOTP`. Tell the user to run
the op in a **real terminal** where the prompt can appear; fall back to
`--otp=<code>` only when no TTY is available and the user supplies a fresh
code. Reminder hook: `.claude/hooks/vowen/npm-otp-flow-nudge/`.
