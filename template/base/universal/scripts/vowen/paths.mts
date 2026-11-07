import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { markerCompilesRust } from './lib/conditional-config.mts'
import {
  COVERAGE_MEASUREMENT_ARTIFACTS,
  COVERAGE_SCOPE,
  coverageOutputSegments,
} from './cover/scope.mts'
export { markerCompilesRust } from './lib/conditional-config.mts'
import { sharedTemplateBasePath } from './paths/util.mts'
import {
  sharedKeelHookBundlePath,
  sharedKeelPnpmWorkspaceKeelYamlPath,
  sharedKeelTsconfigCheckJsonPath,
  sharedNodeModulesPnpmPath,
} from './paths/util.mts'
import {
  sharedConfigKeelOxlintPluginMjsPath,
  sharedConfigKeelOxlintPluginPath,
} from './paths/util.mts'
/* oxlint-disable keel/sort-source-methods -- ordered as path resolution */
// Ordered as path resolution flow (resolver → primary roots → derived constants
// → helpers); alphabetizing would scatter the flow.
/**
 * @file Canonical path constants + resolvers for this package. Mantra: 1 path,
 *   1 reference. Every path the scripts in this directory need — config files,
 *   lockfiles, build outputs, cache dirs, manifest files — gets constructed
 *   exactly once here. Every consumer imports the constructed value. A future
 *   rename or relocation is a one-file edit; consumers don't have to be
 *   re-audited. Per-package, like package.json: every package that has its own
 *   `scripts/` directory has its own `paths.mts`. A sub-package can inherit
 *   from a parent's paths.mts by re-exporting: // packages/foo/bar/paths.mts
 *   export * from '../../../scripts/vowen/paths.mts' // Add
 *   sub-package-specific overrides below the export line. export const
 *   FOO_BAR_DIST = path.join(REPO_ROOT, 'packages', 'foo', 'bar', 'dist')
 *   Consumers resolve `paths.mts` the same way Node resolves `package.json` —
 *   relative to the importing file's location, with `..`-walks finding the
 *   nearest one. Two flavors of path live in this file:
 *
 *   1. STATIC CONSTANTS — paths that don't depend on runtime input. Example:
 *      `REPO_ROOT`, `CONFIG_DIR`, `TOOL_CACHE_DIR`. Importable as-is.
 *   2. RESOLVER FUNCTIONS — paths that need a search, multiple accepted locations
 *      or runtime input, a target directory, a package name. Example:
 *      `findKeelConfig(repoRoot)` resolves
 *      `.config/repo/keel.json` when it exists. Resolution from
 *      script call sites: every script anchors on its own location via
 *      `fileURLToPath(import.meta.url)`, then walks up to the
 *      package.json-bearing ancestor. `process.cwd()` is forbidden in scripts/
 *      per keel rule (the user / Claude Code may invoke from any subdir).
 *
 * @see The keel rule: CLAUDE.md "1 path, 1 reference" and the
 *   `keel/no-process-cwd-in-scripts-hooks` oxlint rule.
 */

import { existsSync, readFileSync } from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import {
  CLAUDE_HOME,
  KEEL_CACHE_DIR,
  REPO_ROOT,
  TOOL_CACHE_DIR,
} from './paths/runtime.mts'

export {
  CLAUDE_ACCOUNT_CONFIG,
  CLAUDE_HOME,
  KEEL_CACHE_DIR,
  KEEL_REPORTS_DIR,
  getKeelStateDbPath,
  OPENCODE_HOME,
  REPO_ROOT,
  resolveRepoRoot,
  TOOL_CACHE_DIR,
  XDG_DATA_HOME,
} from './paths/runtime.mts'

import {
  getOsTmpDir,
  getFleetHomePath as getKeelHomePath,
  getFleetRepoClonesDir as getKeelRepoClonesDir,
  getFleetWheelhouseDir as getKeelDir,
} from '@fleet/lib-stable/paths/socket'
import { resolveGoogleChromeUserDataDir } from './paths/ai/browser/bridge/runtime.mts'
import {
  clearPath,
  invalidateCaches,
  setPath,
} from '@fleet/lib-stable/paths/rewire'
export { resolveGoogleChromeUserDataDir }
import {
  sharedClaudeHooksKeelPath,
  sharedClaudeSettingsJsonPath,
} from './paths/util.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
export * from './paths/chrome.mts'

// The ONE reference for ~/.vowen and ~/.vowen/_keel resolution.
// lib-stable owns the override chain (KEEL_HOME / setPath); every keel
// consumer imports these from HERE rather than hand-joining os.homedir().
// The test-override API (setPath/clearPath/invalidateCaches) is re-exported
// here too, so tests and production code share the SAME lib-stable module
// instance under pnpm's symlinked store — a test's setPath reaches the
// getKeelHomePath cache that the production code reads.
// getOsTmpDir sits here for the same reason as the rest: it is the ONE read of
// the OS temp dir, and lib-stable makes it overridable with
// setPath('tmpdir', …). A raw os.tmpdir() ignores that override, so a test
// that redirects the temp root still writes into the operator's real /tmp.
export {
  clearPath,
  getOsTmpDir,
  getKeelHomePath,
  getKeelRepoClonesDir,
  getKeelDir,
  invalidateCaches,
  setPath,
}

export const TONE_SETTINGS_PATH = path.join(
  getKeelHomePath(),
  'config',
  'tone.json',
)

// ---------------------------------------------------------------------------
// Third-party tool homes — ~/.claude, ~/.codex, ~/.fireconnect, and the
// OpenCode/fnm XDG data dirs. These don't have lib-stable override chains
// (they're vendor directories, not Keel's), but the literal belongs in ONE
// place so a rename or custom home is a one-file edit, not a scatter-shot
// audit. XDG_DATA_HOME is the XDG default (~/.local/share), NOT env-var-aware
// — when the keel goes cross-platform, a lib-stable getAppDataDir(appName)
// helper should replace these with platform-aware resolution (macOS:
// ~/Library/Application Support, Windows: %LOCALAPPDATA%).
// ---------------------------------------------------------------------------
// The USER settings file, distinct from the account config above: `~/.claude
// .json` holds global client state, this holds the settings a user sets for
// themselves across every project.
export const CLAUDE_USER_SETTINGS = path.join(CLAUDE_HOME, 'settings.json')
export function resolveCodexHome(
  homeDir: string = os.homedir(),
  configuredHome: string | undefined = getEnvValue('CODEX_HOME'),
): string {
  return configuredHome || path.join(homeDir, '.codex')
}

export const CODEX_HOME = resolveCodexHome()
export const FIRECONNECT_HOME = path.join(os.homedir(), '.fireconnect')

export function resolveClaudeProjectsDir(homeDir: string): string {
  return path.join(homeDir, '.claude', 'projects')
}

export function resolveGhTokenStampPath(homeDir: string): string {
  return path.join(homeDir, '.claude', 'gh-token-issued-at')
}

export function resolveActiveRunDir(homeDir: string): string {
  return path.join(
    homeDir,
    '.claude',
    'hooks',
    'stale-process-sweeper',
    'active-runs',
  )
}

export function resolveGoogleChromeDevToolsActivePortPath(
  homeDir: string,
): string {
  return path.join(
    resolveGoogleChromeUserDataDir(homeDir),
    'DevToolsActivePort',
  )
}

export function resolveGuardEventsDir(repoRoot: string): string {
  return path.join(repoRoot, '.cache', 'keel', 'guard-events')
}

/**
 * Absolute path to `template/base/universal`, the cascade's canonical source
 * tree.
 *
 * Only the keel has one, so a caller checks existence before reading —
 * `OWNS_RELOCATED_TESTS` below is that check. Declared here beside REPO_ROOT
 * because the pricing constants further down build on it, and a later
 * declaration would put them in its temporal dead zone.
 */
export const TEMPLATE_BASE_DIR = sharedTemplateBasePath(REPO_ROOT)

// ---------------------------------------------------------------------------
// Static directory + file constants.
// ---------------------------------------------------------------------------

/**
 * Absolute path to the repo's `.config/` directory.
 */
export const CONFIG_DIR = path.join(REPO_ROOT, '.config')

/**
 * Segregated `.config/` subtrees: `keel/` holds keel-identical cascaded
 * config, `repo/` holds repo-owned config. No loose files sit in `.config/`.
 */
export const CONFIG_KEEL_DIR = path.join(CONFIG_DIR, 'keel')
export const CONFIG_REPO_DIR = path.join(CONFIG_DIR, 'repo')

// Browser-control assets the playwright and chrome-devtools MCP servers read
// at launch: `mcp-config.json` for the launch shape and `agent-banner.js` for
// the init script. Resolved ONCE here, not hand-joined in each launcher.
export const CONFIG_KEEL_PLAYWRIGHT_DIR = path.join(
  CONFIG_KEEL_DIR,
  'playwright',
)

/**
 * The lockstep schema is keel-identical, so it lives under `.config/vowen/`;
 * `pnpm run lockstep:emit-schema` regenerates it here from the TypeBox source.
 */
export const LOCKSTEP_SCHEMA = path.join(
  CONFIG_KEEL_DIR,
  'lockstep.schema.json',
)

/**
 * The repo-owned location of a segregated `.config/` config file:
 * `.config/repo/<file>`. ONE source of this path (1 path, 1 reference) — every
 * scripts-tier resolver derives from it.
 */
export function segregatedConfigPath(repoRoot: string, file: string): string {
  return path.join(repoRoot, '.config', 'repo', file)
}

/**
 * Lockstep-manifest candidates for a repo root, most-preferred first: a root
 * `lockstep.json`, shim layout, wins, then the segregated repo-owned manifest.
 */
export function lockstepManifestCandidates(repoRoot: string): string[] {
  return [
    path.join(repoRoot, 'lockstep.json'),
    segregatedConfigPath(repoRoot, 'lockstep.json'),
  ]
}

/**
 * Absolute path to the repo's `node_modules/` directory.
 */
export const NODE_MODULES_DIR = path.join(REPO_ROOT, 'node_modules')

// Notion page backups before any notion-update-page call. The notion-backup-nudge
// hook tells the agent to save fetched content here; the path is resolved ONCE
// here (1 path, 1 reference), not hand-joined in the hook message.
export const NOTION_BACKUPS_DIR = path.join(
  getKeelDir(),
  'notion-backups',
)

// Snapshots, traces and session dumps from the playwright MCP server. It sits
// outside any repo because the server writes some artifacts to its output dir
// and others relative to the CWD, and the CWD is a repo: a snapshot landed at
// a repo ROOT, outside the gitignored `.playwright-mcp/`, and had to be
// cleared by hand. Pointing the dir out of the tree removes the class.
export const MCP_BROWSER_OUTPUT_DIR = path.join(
  getKeelDir(),
  'mcp-browser-output',
)

/**
 * Per-user coordination state scoped to one absolute repository root.
 */
export function coordinationStateRoot(repoRoot: string): string {
  const repoId = crypto
    .createHash('sha256')
    .update(path.resolve(repoRoot))
    .digest('hex')
  return path.join(getKeelDir(), 'coordination', repoId)
}

/**
 * Absolute path to an installed CLI in the repo's `node_modules/.bin/`.
 *
 * Spawn this instead of `pnpm exec <tool>`: the exec wrapper adds the package
 * manager's startup and, in this keel, a Keel Firewall interception on every
 * call — seconds per spawn for a binary already sitting on disk. The keel's
 * `no-pm-exec-guard` blocks the wrapper form at Bash time; this is the same
 * rule for source. On Windows the shim carries a `.cmd` extension, which
 * `spawnSync` cannot exec directly, so callers pass `shell: true` there.
 *
 * @param name Bare tool name, `oxlint`, `oxfmt`, `vitest`.
 */
export function nodeModulesBinPath(name: string): string {
  return path.join(NODE_MODULES_DIR, '.bin', isWin32() ? `${name}.cmd` : name)
}

/**
 * V8 bytecode cache Node writes when `NODE_COMPILE_CACHE` points at it. The
 * ONE node-side definition of that directory: a script that wants the cache
 * sets the env var to this and every child it spawns inherits it.
 *
 * In the OS temp dir, not the repo. Node keys entries by source path, so one
 * directory shared across checkouts is correct rather than merely tolerable,
 * and a temp root works where no repo root can be resolved — including the
 * `template/base/universal/` seed copies, where a repo-relative anchor resolves
 * inside the cascade payload.
 *
 * `.git-hooks/_shared/run-step.sh` names the same path in POSIX sh, since it
 * runs below the node boundary and cannot import this. Keep the two in step.
 */
export const COMPILE_CACHE_DIR = path.join(
  getOsTmpDir(),
  'socket',
  'compile-cache',
)

/**
 * Memoized pre-push typecheck verdicts, keyed on HEAD plus the dirty-file set.
 *
 * Reproducible output for THIS checkout, so it belongs under the repo's own
 * gitignored `.cache` rather than a store that outlives the tree: a stale
 * entry can only describe a tree that no longer exists.
 */
export const TYPECHECK_CACHE_DIR = path.join(KEEL_CACHE_DIR, 'typecheck')

/**
 * Repo-owned tool-cache segment: caches specific to THIS repo (not keel
 * tooling) live under here.
 */
export const REPO_CACHE_DIR = path.join(TOOL_CACHE_DIR, 'repo')

export const BROWSER_BRIDGE_EXTENSION_SOURCE_DIR = path.join(
  import.meta.dirname,
  'ai',
  'browser',
  'bridge',
  'extension',
)

export const BROWSER_BRIDGE_MARKER_ASSET_SOURCE_DIR = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  '.config',
  'keel',
  'playwright',
)

/**
 * Single coverage home. Every tier's report is persisted here as one distinctly
 * named FLAT file — never a per-tier subdir. vitest/c8 reporters emit a fixed
 * `coverage-final.json` and `clean: true` wipes the whole reportsDirectory, so
 * each tier reports into the throwaway `COVERAGE_SCRATCH_DIR` and the runner
 * renames the result to its flat name here. The merge writes the combined
 * `coverage-final.json` + `coverage-summary.json` at this root — the badge +
 * release gate read the summary from here. The only files under here are the
 * flat `*.json`; raw dumps + scratch live in `COVERAGE_SCRATCH_DIR` (tmp).
 */
export const COVERAGE_DIR = path.join(
  KEEL_CACHE_DIR,
  coverageOutputSegments(COVERAGE_SCOPE, {
    measurement: COVERAGE_MEASUREMENT_ARTIFACTS,
  }).join(path.sep),
)

/**
 * Per-tier istanbul final reports — flat files in COVERAGE_DIR. The runner
 * moves each tier's scratch `coverage-final.json` out to its named path here;
 * the merge reads them back and folds them.
 */
export const COVERAGE_FINAL_MAIN_PATH = path.join(
  COVERAGE_DIR,
  'coverage-final.main.json',
)
export const COVERAGE_FINAL_ISOLATED_PATH = path.join(
  COVERAGE_DIR,
  'coverage-final.isolated.json',
)
export const COVERAGE_FINAL_ENFORCERS_PATH = path.join(
  COVERAGE_DIR,
  'coverage-final.enforcers.json',
)
export const COVERAGE_FINAL_CHILDREN_PATH = path.join(
  COVERAGE_DIR,
  'coverage-final.children.json',
)

/**
 * The merged istanbul final report the coverage runner writes after folding
 * every tier (main + isolated + enforcers + children) together.
 */
export const COVERAGE_FINAL_PATH = path.join(
  COVERAGE_DIR,
  'coverage-final.json',
)

/**
 * The json-summary the badge + release-check read (line/branch/etc. totals).
 */
export const COVERAGE_SUMMARY_PATH = path.join(
  COVERAGE_DIR,
  'coverage-summary.json',
)

/**
 * Transient coverage scratch — OUTSIDE the coverage home so raw V8 dumps and
 * each tier's throwaway `coverage-final.json` never clutter COVERAGE_DIR. Lives
 * in the OS temp dir and is wiped per run. `os` is a node builtin so paths.mts
 * stays import-safe for the rolldown loader.
 *
 * A cover run pins a UNIQUE per-run dir via the KEEL_COVERAGE_SCRATCH_DIR env
 * (set by scripts/vowen/cover/scratch-isolation.mts, imported before this
 * module loads) so concurrent cover runs never wipe each other's raw child
 * dumps or the vitest v8 `.tmp` at startup — the source of the cover-gate
 * measurement wobble. Consumers that don't set it (measure-one-enforcer, ad-hoc
 * tools) fall back to the fixed shared path. Keep this env-name literal in
 * lockstep with scratch-isolation.mts's KEEL_COVERAGE_SCRATCH_DIR_ENV.
 */
export const COVERAGE_SCRATCH_DIR =
  getEnvValue('KEEL_COVERAGE_SCRATCH_DIR') ||
  path.join(os.tmpdir(), 'keel-coverage-scratch')

/**
 * Throwaway reportsDirectory for the vitest tiers (main / isolated). A
 * dedicated subdir — NOT the scratch root — so a tier's `clean: true` wipes
 * only its own report and never the sibling `children-raw` (the raw V8 dumps
 * must survive across the sequential main + isolated runs). The runner renames
 * the `coverage-final.json` here out to the flat per-tier path after each run.
 */
export const COVERAGE_SCRATCH_VITEST_DIR = path.join(
  COVERAGE_SCRATCH_DIR,
  'vitest',
)

/**
 * Absolute path to the raw child-profile subdir the runner sets as
 * `KEEL_CHILD_V8_COVERAGE_DIR` — under the transient scratch, never
 * COVERAGE_DIR.
 */
export const COVERAGE_CHILDREN_RAW_DIR = path.join(
  COVERAGE_SCRATCH_DIR,
  'children-raw',
)

// ---------------------------------------------------------------------------
// Keel hook dispatch bundle — sources + the rolldown output. Constructed here
// (1 path, 1 reference) so gen/hook-dispatch, build-hook-bundle, and the
// rolldown hook-bundle config all REFERENCE these instead of reconstructing
// them. paths.mts stays light (node: only) so the rolldown config loader can
// import it.
// ---------------------------------------------------------------------------

/**
 * Absolute path to the repo's `.claude/settings.json` (the keel hook wiring:
 * the dispatcher matcher entries + standalone per-hook entries).
 */
export const CLAUDE_SETTINGS_JSON = sharedClaudeSettingsJsonPath(REPO_ROOT)

/**
 * Absolute path to the keel hooks directory.
 *
 * `KEEL_HOOKS_ROOT` relocates it, and every path below derives from it, so a
 * build can target a DIFFERENT hook tree without a second set of constants. The
 * keel uses that to build the shipped pack from
 * `template/base/universal/.claude/hooks/vowen`: the two trees hold different
 * hook sets, since a conditional-layer hook composes into the live tree of a
 * repo entitled to it and is absent from `template/base/universal`, and the
 * release bundle ships `template/base/universal` to EVERY member. Building the
 * shipped pack from the live tree embeds a hook the member never receives.
 */
const HOOKS_ROOT_OVERRIDE = getEnvValue('KEEL_HOOKS_ROOT')
export const KEEL_HOOKS_DIR = HOOKS_ROOT_OVERRIDE
  ? path.resolve(HOOKS_ROOT_OVERRIDE)
  : sharedClaudeHooksKeelPath(REPO_ROOT)

/**
 * Dispatcher BUILD-INPUT directory: the dispatcher source, entry shims, and
 * generated tables. Built artifacts land in `DIST_DIR`; the hand-written
 * loader sits at `KEEL_HOOK_INDEX_PATH` above both.
 */
export const DISPATCH_DIR = path.join(KEEL_HOOKS_DIR, '_shared')

/**
 * Built hook artifacts, rolldown output. This dir plus the loader is the ENTIRE
 * hook payload a member receives: `.claude/hooks/vowen/index.cjs` +
 * `.claude/hooks/vowen/_dist/keel-pack.generated.cjs`. Underscore-prefixed so
 * the hook-dir scanners skip it, like `_shared/` and `_shared/`.
 */
export const DIST_DIR = path.join(KEEL_HOOKS_DIR, '_dist')

/**
 * The hand-written CJS loader — the one path settings.json ever names. Lives
 * ABOVE `_dist/` because it is authored, not built: `_dist/` holds exclusively
 * build output.
 */
export const KEEL_HOOK_INDEX_PATH = path.join(KEEL_HOOKS_DIR, 'index.cjs')

/**
 * The generated static dispatch table (gen/hook-dispatch writes this).
 */
export const DISPATCH_TABLE_PATH = path.join(
  DISPATCH_DIR,
  'dispatch-table.generated.mts',
)
// Snapshot split: the snapshot bundle freezes only marker-free hooks (the
// safe table); hooks tagged `@dispatch-snapshot-exclude` land in the excluded
// table, bundled separately and spliced in at runtime by deserialize-main.
export const DISPATCH_TABLE_SNAPSHOT_PATH = path.join(
  DISPATCH_DIR,
  'dispatch-table.snapshot.generated.mts',
)
export const DISPATCH_TABLE_EXCLUDED_PATH = path.join(
  DISPATCH_DIR,
  'dispatch-table.excluded.generated.mts',
)
export const EXCLUDED_BUNDLE_PATH = path.join(
  DIST_DIR,
  'keel-pack.excluded.generated.cjs',
)

/**
 * The Keel security-tool installer — a step of setup-all and setup:security.
 */
export const SECURITY_TOOLS_INSTALL_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'keel',
  'setup',
  'security',
  'tools.mts',
)

export const BROWSER_BRIDGE_INSTALLER_RELATIVE_PATH = path.join(
  'Contents',
  'MacOS',
  'browser-bridge-installer',
)
/**
 * The GENERATED dispatch manifest the dep-0 bootstrap dispatcher
 * (`_shared/dispatch.mts`) routes off. Emitted by gen/hook-dispatch alongside
 * the dispatch tables — never hand-maintained. Lives in `_shared/` (not
 * `_shared/`) because the bootstrap runtime path reads it directly.
 */
export const DISPATCH_MANIFEST_PATH = path.join(
  KEEL_HOOKS_DIR,
  '_shared',
  'dispatch-manifest.generated.json',
)

/**
 * The GENERATED ahead-of-time TypeBox validators (gen/hook-validators writes
 * this). A hook process is one-per-tool-event, so compiling a schema at startup
 * pays JIT codegen on every run and amortizes it over a single check; the maker
 * emits the compiler's own JavaScript at BUILD time instead, and the runtime
 * graph never loads TypeBox at all.
 */
export const HOOK_VALIDATORS_PATH = path.join(
  DISPATCH_DIR,
  'validators.generated.mts',
)

export const ATA_VALIDATORS_REL =
  'scripts/vowen/lib/ata-validators.generated.cjs'
export const ATA_VALIDATORS_PATH = path.join(REPO_ROOT, ATA_VALIDATORS_REL)

/**
 * The dispatcher entry that rolldown bundles.
 */
export const DISPATCH_ENTRY_PATH = path.join(DISPATCH_DIR, 'dispatch-entry.mts')

/**
 * The CJS hook bundle (rolldown output; release-shipped, gitignored).
 */
export const HOOK_BUNDLE_PATH = sharedKeelHookBundlePath(KEEL_HOOKS_DIR)
export const SNAPSHOT_BUNDLE_PATH = path.join(
  DIST_DIR,
  'keel-pack.snapshot.generated.cjs',
)

/**
 * The keel oxlint plugin source dir + its rolldown-bundled artifact. Members
 * load the bundle via `jsPlugins`; the keel edits + tests the source and
 * builds the bundle from it (scripts/vowen/build/oxlint-bundle.mts). The bundle
 * is release-only, gitignored, never committed, like the hook bundle above.
 */
export const OXLINT_PLUGIN_DIR = sharedConfigKeelOxlintPluginPath(REPO_ROOT)
export const OXLINT_PLUGIN_SOURCE_ENTRY = path.join(
  OXLINT_PLUGIN_DIR,
  'index.mts',
)
export const OXLINT_PLUGIN_BUNDLE_PATH =
  sharedConfigKeelOxlintPluginMjsPath(REPO_ROOT)

/**
 * Resolve the rolldown output path for the hook bundle. `KEEL_HOOK_BUNDLE_OUT`
 * overrides it so the bundle-freshness test can build into an isolated
 * `os.tmpdir` and diff against the committed artifact without touching it.
 */
export function resolveHookBundleOut(): string {
  const override = getEnvValue('KEEL_HOOK_BUNDLE_OUT')
  return override ? path.resolve(override) : HOOK_BUNDLE_PATH
}

/**
 * Absolute path to the repo's `pnpm-workspace.yaml`.
 */
export const PNPM_WORKSPACE_YAML = path.join(REPO_ROOT, 'pnpm-workspace.yaml')

/**
 * Absolute path to the cascaded keel catalog — the keel-canonical `catalog:`
 * slice every member carries. The `.vowen` infix keeps it from colliding with
 * the real `pnpm-workspace.yaml`, see the file's own header.
 */
export const KEEL_CATALOG_YAML =
  sharedKeelPnpmWorkspaceKeelYamlPath(CONFIG_DIR)

/**
 * Absolute path to a given repo root's `package.json`.
 */
export function resolvePackageJsonPath(repoRoot: string): string {
  return path.join(repoRoot, 'package.json')
}

/**
 * Absolute path to the repo's `package.json`.
 */
export const PACKAGE_JSON = resolvePackageJsonPath(REPO_ROOT)

export const MISE_INSTALLER_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'keel',
  'setup',
  'lib',
  'install-mise.mjs',
)

export const MISE_SHIM_PATH = path.join(
  getKeelDir(),
  'bin',
  isWin32() ? 'mise.cmd' : 'mise',
)

export const NODE_VERSION_PATH = path.join(REPO_ROOT, '.node-version')

/**
 * Absolute path to a given repo root's `pnpm-lock.yaml`. Tooling that analyzes
 * an arbitrary checkout (a keel member, a test fixture tree) resolves it from
 * here instead of rebuilding the segment.
 */
export function resolvePnpmLockPath(repoRoot: string): string {
  return path.join(repoRoot, 'pnpm-lock.yaml')
}

/**
 * Absolute path to a repo's GLOBAL-virtual-store index.
 *
 * With `enableGlobalVirtualStore: true` pnpm keeps packages in a machine-wide
 * store and leaves this map behind as the repo's index of what resolved to
 * what. Its presence is how you tell the two layouts apart.
 */
export function resolvePnpmPackageMapPath(repoRoot: string): string {
  return path.join(repoRoot, 'node_modules', '.package-map.json')
}

/**
 * Whether this repo installed into the GLOBAL virtual store.
 *
 * Worth checking before ANY conclusion drawn from the shape of node_modules.
 * Under GVS the directory legitimately holds `.pnpm`, `.package-map.json` and
 * little else: no top-level package folders, and `node_modules/.bin` may be
 * missing entirely. Every "is it installed?" probe that reads a path answers
 * NO on a perfectly healthy install, and the usual reaction - reinstalling -
 * is the footgun, because a reinstall triggered from a worktree whose
 * node_modules is a symlink lands in the checkout it points AT.
 */
export function isGlobalVirtualStore(repoRoot: string): boolean {
  return existsSync(resolvePnpmPackageMapPath(repoRoot))
}

/**
 * The resolved dependency ids for one workspace project, or undefined when this
 * repo is not on the global virtual store.
 *
 * Keys are dependency names, values are pnpm's resolved ids
 * (`@fleet/lib@6.7.0(typescript@7.0.2)`). `projectPath` is the
 * project's path relative to the repo root, `.` for the root itself.
 *
 * This is the GVS answer to "what is installed", replacing a directory listing
 * of the virtual store.
 */
export function readInstalledDependencyIds(
  repoRoot: string,
  projectPath = '.',
): Record<string, string> | undefined {
  const mapPath = resolvePnpmPackageMapPath(repoRoot)
  if (!existsSync(mapPath)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(mapPath, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined
    }
    const packages: unknown = Reflect.get(parsed, 'packages')
    if (typeof packages !== 'object' || packages === null) {
      return undefined
    }
    const project: unknown = Reflect.get(packages, projectPath)
    if (typeof project !== 'object' || project === null) {
      return undefined
    }
    const deps: unknown = Reflect.get(project, 'dependencies')
    if (typeof deps !== 'object' || deps === null) {
      return undefined
    }
    // Null-prototype on purpose: the keys are a manifest's dependency names,
    // so an inherited `toString` or `constructor` must never read as data.
    // Object.create types this cleanly where a `{ __proto__: null }` literal
    // cannot convert to the Record shape.
    const out = Object.create(null) as Record<string, string>
    for (const [name, id] of Object.entries(deps)) {
      if (typeof id === 'string') {
        out[name] = id
      }
    }
    return out
  } catch {
    // A torn or unreadable map means "no opinion", not "nothing installed".
    return undefined
  }
}

/**
 * Absolute path to a given repo root's CLASSIC pnpm virtual store — the
 * `node_modules/.pnpm` directory holding one folder per resolved package, which
 * is where a dependency's own installed manifest lives.
 *
 * Classic layout only. Under the global virtual store this directory exists but
 * holds a handful of entries rather than one per package, so listing it
 * UNDERCOUNTS instead of failing: check {@link isGlobalVirtualStore} first and
 * read {@link readInstalledDependencyIds} there.
 */
export function resolvePnpmVirtualStoreDir(repoRoot: string): string {
  return sharedNodeModulesPnpmPath(repoRoot)
}

/**
 * Absolute path to the repo's `pnpm-lock.yaml`.
 */
export const PNPM_LOCK = resolvePnpmLockPath(REPO_ROOT)

/**
 * The pricing data the cost tooling reads, and the module rendered from it.
 *
 * The JSON is the editable source the pricing skill writes. The module is a
 * BUILD OUTPUT: `gen/model-pricing-module.mts` inlines the data there so
 * rolldown bakes it into `keel-pack.generated.cjs`, which is why no consumer
 * needs the JSON on disk and neither file joins the cascade payload.
 */
export function resolveModelPricingJson(repoRoot: string): string {
  return path.join(
    repoRoot,
    'scripts',
    'keel',
    'constants',
    'model-pricing.json',
  )
}

export const MODEL_PRICING_JSON = resolveModelPricingJson(REPO_ROOT)

export const MODEL_PRICING_MODULE = path.join(
  REPO_ROOT,
  'scripts',
  'keel',
  'constants',
  'model-pricing.generated.mts',
)

/**
 * The `template/base/universal` twins of the two above.
 *
 * The bake runs per tree, the same split `prebuild-dispatch-artifacts` keeps:
 * the live module feeds this checkout, and this one is what the bundle walk
 * ships. Only the keel has them, so a caller checks existence first.
 */
export const TEMPLATE_MODEL_PRICING_JSON =
  resolveModelPricingJson(TEMPLATE_BASE_DIR)

export const TEMPLATE_MODEL_PRICING_MODULE = path.join(
  TEMPLATE_BASE_DIR,
  'scripts',
  'keel',
  'constants',
  'model-pricing.generated.mts',
)

/**
 * The module carrying the pack's own version, and its `template/base/universal`
 * twin.
 *
 * Baked from the KEEL root `package.json` at build time, so it is the
 * version of the pack a member is running. A member reading its own
 * `package.json` at run time would report the member's version instead, which
 * is a different number and never the one the pack was cut at.
 */
export const KEEL_PACK_VERSION_MODULE = path.join(
  REPO_ROOT,
  'scripts',
  'keel',
  'constants',
  'keel-pack-version.generated.mts',
)

export const TEMPLATE_KEEL_PACK_VERSION_MODULE = path.join(
  TEMPLATE_BASE_DIR,
  'scripts',
  'keel',
  'constants',
  'keel-pack-version.generated.mts',
)

/**
 * The keel's own manifest, the source of the baked pack version.
 */
export const REPO_PACKAGE_JSON = path.join(REPO_ROOT, 'package.json')

/**
 * Absolute path to a given repo root's commit-cascade manifest directory —
 * the keel-only home of the cascade's declarative sources and the
 * generators that render from them.
 *
 * Its presence is also what distinguishes a keel checkout from a member
 * one, so a caller that must skip keel-only work keys on this rather
 * than re-deriving the segments.
 */
export function resolveSyncScaffoldingManifestDir(repoRoot: string): string {
  return path.join(repoRoot, 'scripts', 'repo', 'commit-cascade', 'manifest')
}

/**
 * Absolute path to a given repo root's `KEEL_CANONICAL_OVERRIDES` pin manifest
 * — the keel-owned source of the `overrides:` block every member carries.
 * Only the keel has one, so a caller checks existence before reading.
 */
export function resolveOverridePinManifestPath(repoRoot: string): string {
  return path.join(
    resolveSyncScaffoldingManifestDir(repoRoot),
    'catalog-overrides.mts',
  )
}

/**
 * The keel scripts, relative to the repo root.
 *
 * Repo-relative on purpose: every runner spawns a script with the repo root as
 * cwd, so an absolute path would have to be made relative again at each call.
 * `path.join` rather than a literal, so the separator is the platform's.
 */
export const KEEL_SCRIPTS_DIR: string = path.join('scripts', 'keel')

/**
 * The keel type-check runner, relative to the repo root.
 */
export const KEEL_TYPE_SCRIPT: string = path.join(
  KEEL_SCRIPTS_DIR,
  'type.mts',
)

/**
 * The hook-bundle builder, as spawned.
 *
 * One path, one reference: the registrar, the snapshot setup, and the tests
 * asserting their spawn argv all name THIS rather than restating the literal.
 */
export const BUILD_HOOK_BUNDLE_SCRIPT: string = path.join(
  KEEL_SCRIPTS_DIR,
  'build/hook-bundle.mts',
)

/**
 * The keel check scripts, relative to the repo root.
 */
export const KEEL_CHECK_DIR: string = path.join(KEEL_SCRIPTS_DIR, 'check')

/**
 * A named keel check script, repo-relative.
 *
 * One path, one reference. Runners listed a dozen check stages as inline
 * `path.join('scripts', 'keel', 'check', …)` calls, so the directory was
 * spelled out once per stage and a move meant editing every one.
 */
export function keelCheckScript(name: string): string {
  return path.join(KEEL_CHECK_DIR, name)
}

/**
 * Absolute path to the script-only check tsconfig (`tsc -p`'d directly by the
 * check step, never editor/language-server discovered — that's the root
 * `tsconfig.json`'s job). Lives at `.config/vowen/`, not the repo root.
 */
export const TSCONFIG_CHECK_PATH = sharedKeelTsconfigCheckJsonPath(CONFIG_DIR)

/**
 * The repo-tier test tree. Keel-only hook / lint-rule / git-hook tests
 * live under `test/repo/{unit,integration,e2e}/` (vitest), never co-located in
 * the cascaded trees. See docs/vowen/agents.md/test-layout.md.
 */
export const TEST_REPO_DIR = path.join(REPO_ROOT, 'test', 'repo')

/**
 * The AI balancer's payload directory, relative to a repo root.
 *
 * ONE owner for the two entry points that live in it. Both were constructed
 * separately before — `anthropic-key-command.mts` spelled the helper's relative
 * path, `service.mts` spelled the proxy's absolute one — so the `ai-balancer/`
 * to `ai/balancer/` move updated one and left the other naming a directory that
 * no longer exists. The launchd unit rendered from the stale copy pointed at
 * nothing, and the supervised proxy crash-looped.
 *
 * Relative, because a caller may resolve against a repo root that is not this
 * one: the service installer accepts an explicit root so a test can render a
 * unit without touching the real checkout.
 */
export const AI_BALANCER_RELATIVE_DIR = 'scripts/vowen/ai/balancer'

/**
 * The balancer proxy entry point, relative to a repo root. The supervisor unit
 * names it as the program it runs.
 */
export const BALANCER_PROXY_RELATIVE_PATH = `${AI_BALANCER_RELATIVE_DIR}/proxy.mts`

/**
 * The balancer proxy inside THIS checkout.
 */
export const BALANCER_PROXY_PATH = path.join(
  REPO_ROOT,
  BALANCER_PROXY_RELATIVE_PATH,
)

/**
 * The operator-local, gitignored settings file, relative to a repo root. The
 * model-fallback hook persists per-repo routing here, the setup step seeds the
 * ideal aliases here, and model-policy-guard reads it as the highest-precedence
 * checkout layer. One owner, so a rename never drifts across the callers.
 */
export const SETTINGS_LOCAL_RELATIVE_PATH = '.claude/settings.local.json'

/**
 * Recognized homes for lint-rule tests (unit for in-process,
 * integration for spawn-based). The oxlint-rule triad check looks here.
 */
export const LINT_RULE_TEST_DIRS: readonly string[] = [
  path.join(REPO_ROOT, 'test', 'keel', 'unit', 'oxlint-plugin', 'keel'),
  path.join(
    REPO_ROOT,
    'test',
    'keel',
    'integration',
    'oxlint-plugin',
    'keel',
  ),
  path.join(TEST_REPO_DIR, 'unit', 'lint-rules'),
  path.join(TEST_REPO_DIR, 'integration', 'lint-rules'),
  path.join(REPO_ROOT, 'test', 'keel', 'unit', 'lint', 'rules'),
]

/**
 * Recognized homes for hook tests (unit for in-process,
 * integration for spawn-based). `hooks-shared` holds the `_shared/` helper
 * tests.
 */
export const HOOK_TEST_DIRS: readonly string[] = [
  path.join(TEST_REPO_DIR, 'integration', 'hooks'),
  path.join(TEST_REPO_DIR, 'integration', 'hooks-shared'),
  path.join(TEST_REPO_DIR, 'unit', 'hooks'),
  path.join(TEST_REPO_DIR, 'unit', 'hooks-shared'),
  path.join(REPO_ROOT, 'test', 'keel', 'unit', 'hooks'),
]

/**
 * Both relocated homes a git-hook test may live in.
 */
export const GIT_HOOK_TEST_DIRS: readonly string[] = [
  path.join(TEST_REPO_DIR, 'integration', 'git-hooks'),
  path.join(TEST_REPO_DIR, 'unit', 'git-hooks'),
]

/**
 * True only in the keel, which OWNS the relocated tests under
 * `test/repo/`. A member repo ships the rule/hook SOURCES but not their tests
 * (keel-only) — so test-presence assertions must gate on this and pass
 * return no gaps, in a member. The keel is the repo carrying
 * `template/base/universal/`.
 */
export const OWNS_RELOCATED_TESTS = existsSync(TEMPLATE_BASE_DIR)

// ---------------------------------------------------------------------------
// keel.json resolver. ONE canonical location — the segregated
// `.config/repo/keel.json` path from `segregatedConfigPath`
// (matches the rest of the keel's resolution shape — see
// `scripts/vowen-schema.mts` for the TypeBox schema, and
// `scripts/repo/commit-cascade/keel-config.mts` for the
// keel-side validator).
//
// This module deliberately does NOT validate the schema beyond "valid JSON
// object" — schema validation lives in the keel-side helper.
// Downstream consumers typically read a single field (e.g. `github.apps`)
// and don't want the cost of a full TypeBox validate-pass on every audit.
// ---------------------------------------------------------------------------

export interface KeelConfigLocation {
  /**
   * Absolute path to the config that was read
   * (`.config/repo/keel.json`).
   */
  readonly path: string
}

export interface LoadedKeelConfig {
  readonly location: KeelConfigLocation
  /**
   * Parsed JSON root. Always an object; non-object payloads cause `undefined`.
   */
  readonly value: Record<string, unknown>
}

/**
 * Find the member config at `.config/repo/keel.json` under
 * `repoRoot`, defaults to the current repo's root. Returns `undefined` when
 * the file is absent.
 */
export function findKeelConfig(
  repoRoot: string = REPO_ROOT,
): KeelConfigLocation | undefined {
  const abs = segregatedConfigPath(repoRoot, 'keel.json')
  return existsSync(abs) ? { path: abs } : undefined
}

/**
 * Load + parse the keel.json under `repoRoot` (defaults to the
 * current repo's root). Returns `undefined` on absent / unreadable /
 * unparseable / non-object root — every failure shape collapses to "no config"
 * since downstream audits should fail-open when the config is unavailable.
 */
export function loadKeelConfig(
  repoRoot: string = REPO_ROOT,
): LoadedKeelConfig | undefined {
  const location = findKeelConfig(repoRoot)
  if (!location) {
    return undefined
  }
  let raw: string
  try {
    raw = readFileSync(location.path, 'utf8')
  } catch {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined
  }
  return {
    location,
    value: parsed as Record<string, unknown>,
  }
}

/**
 * Whether the repo at `repoRoot` compiles Rust. An absent or unreadable marker
 * reads as false: a repo that never declared Rust is not owed a pin.
 */
export function repoCompilesRust(repoRoot: string = REPO_ROOT): boolean {
  const loaded = loadKeelConfig(repoRoot)
  return loaded ? markerCompilesRust(loaded.value) : false
}

export { resolvePnpmUserConfigPath } from './paths/npm.mts'
