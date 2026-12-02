import { markerCompilesRust } from './lib/conditional-config.mts'
import { isWin32 } from './constants/platform.mts'
import {
  COVERAGE_MEASUREMENT_ARTIFACTS,
  COVERAGE_SCOPE,
  coverageOutputSegments,
} from './cover/scope.mts'
export { markerCompilesRust } from './lib/conditional-config.mts'
import { sharedTemplateBasePath } from './paths/util.mts'
import {
  sharedVowenHookBundlePath,
  sharedVowenPnpmWorkspaceVowenYamlPath,
  sharedVowenTsconfigCheckJsonPath,
  sharedNodeModulesPnpmPath,
} from './paths/util.mts'
import {
  sharedConfigVowenOxlintPluginMjsPath,
  sharedConfigVowenOxlintPluginPath,
} from './paths/util.mts'
/* oxlint-disable vowen/sort-source-methods -- ordered as path resolution */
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
 *   export * from '../../../.vowen/scripts/paths.mts' // Add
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
 *      `findVowenConfig(repoRoot)` resolves `.config/repo/vowen.json` when it
 *      exists. Resolution from script call sites: every script anchors on its
 *      own location via `fileURLToPath(import.meta.url)`, then walks up to the
 *      package.json-bearing ancestor. `process.cwd()` is forbidden in scripts/
 *      per vowen rule (the user / Claude Code may invoke from any subdir).
 *
 * @see The vowen rule: CLAUDE.md "1 path, 1 reference" and the
 *   `vowen/no-process-cwd-in-scripts-hooks` oxlint rule.
 */

import { existsSync, readFileSync } from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { hasVowenHookSource } from './member/vowen-source-present.mts'
import { AI_SOURCE_RELATIVE_DIR } from './paths/ai.mts'
import {
  CLAUDE_HOME,
  VOWEN_CACHE_DIR,
  REPO_ROOT,
  TOOL_CACHE_DIR,
} from './paths/runtime.mts'
import {
  getVowenHomePath,
  getVowenRepoClonesDir,
  getVowenDir,
  getOsTmpDir,
  getEnvValue,
  clearPath,
  setPath,
} from './paths/runtime.mts'

export {
  CLAUDE_ACCOUNT_CONFIG,
  CLAUDE_HOME,
  VOWEN_CACHE_DIR,
  VOWEN_REPORTS_DIR,
  OPENCODE_HOME,
  REPO_ROOT,
  resolveRepoRoot,
  TOOL_CACHE_DIR,
  XDG_DATA_HOME,
  getVowenStateDbPath,
} from './paths/runtime.mts'

export const BROWSER_JEV_SOURCE_RELATIVE_DIR = `${AI_SOURCE_RELATIVE_DIR}/browser/agent/jev`
export const BROWSER_JEV_SOURCE_DIR = path.join(
  REPO_ROOT,
  BROWSER_JEV_SOURCE_RELATIVE_DIR,
)
import {
  sharedClaudeHooksVowenPath,
  sharedClaudeSettingsJsonPath,
} from './paths/util.mts'

// The ONE reference for ~/.vowen and ~/.vowen/_vowen resolution. Every vowen
// consumer imports these here rather than rebuilding the paths. Path getters
// read overrides on every call; changing an override therefore needs no cache
// invalidation.
export {
  clearPath,
  getOsTmpDir,
  getVowenHomePath,
  getVowenRepoClonesDir,
  getVowenDir,
  setPath,
}

export const TONE_SETTINGS_PATH = path.join(
  getVowenHomePath(),
  'config',
  'tone.json',
)

// ---------------------------------------------------------------------------
// Third-party tool homes — ~/.claude, ~/.codex, ~/.fireconnect, and the
// OpenCode/fnm XDG data dirs. These don't have Vowen path overrides
// (they're vendor directories, not Vowen's), but the literal belongs in ONE
// place so a rename or custom home is a one-file edit, not a scatter-shot
// audit. XDG_DATA_HOME is the XDG default (~/.local/share), NOT env-var-aware
// — when the vowen goes cross-platform, a platform-aware getAppDataDir(appName)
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

export function resolveGuardEventsDir(repoRoot: string): string {
  return path.join(repoRoot, '.cache', 'vowen', 'guard-events')
}

/**
 * Absolute path to `template/base/universal`, the sync's canonical source
 * tree.
 *
 * Only the vowen has one, so a caller checks existence before reading —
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
 * Segregated `.config/` subtrees: `vowen/` holds vowen-identical synced
 * config, `repo/` holds repo-owned config. No loose files sit in `.config/`.
 */
export const CONFIG_VOWEN_DIR = path.join(CONFIG_DIR, 'vowen')
export const CONFIG_REPO_DIR = path.join(CONFIG_DIR, 'repo')

// Trusted agent-browser MCP settings and policy. Resolved ONCE here, not
// hand-joined in launchers.
export const CONFIG_VOWEN_AGENT_BROWSER_DIR = path.join(
  CONFIG_VOWEN_DIR,
  'agent-browser',
)

/**
 * The lockstep schema is vowen-identical, so it lives under `.config/`;
 * `pnpm run lockstep:emit-schema` regenerates it here from the TypeBox source.
 */
export const LOCKSTEP_SCHEMA = path.join(
  CONFIG_VOWEN_DIR,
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
export const NOTION_BACKUPS_DIR = path.join(getVowenDir(), 'notion-backups')

/**
 * Per-user coordination state scoped to one absolute repository root.
 */
export function coordinationStateRoot(repoRoot: string): string {
  const repoId = crypto
    .createHash('sha256')
    .update(path.resolve(repoRoot))
    .digest('hex')
  return path.join(getVowenDir(), 'coordination', repoId)
}

/**
 * Absolute path to an installed CLI in the repo's `node_modules/.bin/`.
 *
 * Spawn this instead of `pnpm exec <tool>`: the exec wrapper adds the package
 * manager's startup and, in this vowen, a PURL Guard interception on every
 * call — seconds per spawn for a binary already sitting on disk. The vowen's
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
 * inside the sync payload.
 *
 * `.git-hooks/shared/run-step.sh` names the same path in POSIX sh, since it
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
export const TYPECHECK_CACHE_DIR = path.join(VOWEN_CACHE_DIR, 'typecheck')

/**
 * Repo-owned tool-cache segment: caches specific to THIS repo (not vowen
 * tooling) live under here.
 */
export const REPO_CACHE_DIR = path.join(TOOL_CACHE_DIR, 'repo')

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
  VOWEN_CACHE_DIR,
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
 * A cover run pins a UNIQUE per-run dir via the VOWEN_COVERAGE_SCRATCH_DIR env
 * (set by .vowen/scripts/cover/scratch-isolation.mts, imported before this
 * module loads) so concurrent cover runs never wipe each other's raw child
 * dumps or the vitest v8 `.tmp` at startup — the source of the cover-gate
 * measurement wobble. Consumers that don't set it (measure-one-enforcer, ad-hoc
 * tools) fall back to the fixed shared path. Keep this env-name literal in
 * lockstep with scratch-isolation.mts's VOWEN_COVERAGE_SCRATCH_DIR_ENV.
 */
export const COVERAGE_SCRATCH_DIR =
  getEnvValue('VOWEN_COVERAGE_SCRATCH_DIR') ||
  path.join(os.tmpdir(), 'vowen-coverage-scratch')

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
 * `VOWEN_CHILD_V8_COVERAGE_DIR` — under the transient scratch, never
 * COVERAGE_DIR.
 */
export const COVERAGE_CHILDREN_RAW_DIR = path.join(
  COVERAGE_SCRATCH_DIR,
  'children-raw',
)

// ---------------------------------------------------------------------------
// Vowen hook dispatch bundle — sources + the rolldown output. Constructed here
// (1 path, 1 reference) so gen/hook-dispatch, build-hook-bundle, and the
// rolldown hook-bundle config all REFERENCE these instead of reconstructing
// them. paths.mts stays light (node: only) so the rolldown config loader can
// import it.
// ---------------------------------------------------------------------------

/**
 * Absolute path to the repo's `.claude/settings.json` (the vowen hook wiring:
 * the dispatcher matcher entries + standalone per-hook entries).
 */
export const CLAUDE_SETTINGS_JSON = sharedClaudeSettingsJsonPath(REPO_ROOT)

/**
 * Absolute path to the vowen hooks directory.
 *
 * `VOWEN_HOOKS_ROOT` relocates it, and every path below derives from it, so a
 * build can target a DIFFERENT hook tree without a second set of constants. The
 * vowen uses that to build the shipped pack from
 * `packages/ai/catalog/hooks/vowen`: the two trees hold different
 * hook sets, since a conditional-layer hook composes into the live tree of a
 * repo entitled to it and is absent from `template/base/universal`, and the
 * release bundle ships `template/base/universal` to EVERY member. Building the
 * shipped pack from the live tree embeds a hook the member never receives.
 */
const HOOKS_ROOT_OVERRIDE = getEnvValue('VOWEN_HOOKS_ROOT')
const CLAUDE_VOWEN_HOOKS_DIR = HOOKS_ROOT_OVERRIDE
  ? path.resolve(HOOKS_ROOT_OVERRIDE)
  : sharedClaudeHooksVowenPath(REPO_ROOT)
export const CATALOG_VOWEN_HOOKS_DIR = path.join(
  REPO_ROOT,
  'packages',
  'ai',
  'catalog',
  'hooks',
  'vowen',
)
export const VOWEN_HOOKS_DIR =
  HOOKS_ROOT_OVERRIDE ||
  hasVowenHookSource(REPO_ROOT, CLAUDE_VOWEN_HOOKS_DIR) ||
  !hasVowenHookSource(REPO_ROOT, CATALOG_VOWEN_HOOKS_DIR)
    ? CLAUDE_VOWEN_HOOKS_DIR
    : CATALOG_VOWEN_HOOKS_DIR

/**
 * Dispatcher BUILD-INPUT directory: the dispatcher source, entry shims, and
 * generated tables. Built artifacts land in `DIST_DIR`; the hand-written
 * loader sits at `VOWEN_HOOK_INDEX_PATH` above both.
 */
export const DISPATCH_DIR = path.join(VOWEN_HOOKS_DIR, 'shared')

/**
 * Built hook artifacts, rolldown output. This dir plus the loader is the ENTIRE
 * hook payload a member receives: `.claude/hooks/vowen/index.cjs` +
 * `.claude/hooks/vowen/dist/vowen-pack.generated.cjs`. Underscore-prefixed so
 * the hook-dir scanners skip it, like `_shared/` and `_shared/`.
 */
export const DIST_DIR = path.join(CLAUDE_VOWEN_HOOKS_DIR, 'dist')

/**
 * The hand-written CJS loader — the one path settings.json ever names. Lives
 * ABOVE `dist/` because it is authored, not built: `dist/` holds exclusively
 * build output.
 */
export const VOWEN_HOOK_INDEX_PATH = path.join(
  CLAUDE_VOWEN_HOOKS_DIR,
  'index.cjs',
)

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
  'vowen-pack.excluded.generated.cjs',
)

/**
 * The Vowen security-tool installer — a step of setup-all and setup:security.
 */
export const SECURITY_TOOLS_INSTALL_PATH = path.join(
  REPO_ROOT,
  'scripts',
  'vowen',
  'setup',
  'security',
  'tools.mts',
)

/**
 * The GENERATED dispatch manifest the dep-0 bootstrap dispatcher
 * (`_shared/dispatch.mts`) routes off. Emitted by gen/hook-dispatch alongside
 * the dispatch tables — never hand-maintained. Lives in `_shared/` (not
 * `_shared/`) because the bootstrap runtime path reads it directly.
 */
export const DISPATCH_MANIFEST_PATH = path.join(
  VOWEN_HOOKS_DIR,
  'shared',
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
  '.vowen/scripts/lib/ata-validators.generated.cjs'
export const ATA_VALIDATORS_PATH = path.join(REPO_ROOT, ATA_VALIDATORS_REL)

/**
 * The dispatcher entry that rolldown bundles.
 */
export const DISPATCH_ENTRY_PATH = path.join(DISPATCH_DIR, 'dispatch-entry.mts')

/**
 * The CJS hook bundle (rolldown output; release-shipped, gitignored).
 */
export const HOOK_BUNDLE_PATH = sharedVowenHookBundlePath(
  CLAUDE_VOWEN_HOOKS_DIR,
)
export const SNAPSHOT_BUNDLE_PATH = path.join(
  DIST_DIR,
  'vowen-pack.snapshot.generated.cjs',
)
export const HOOK_SNAPSHOT_BLOB_PATH = path.join(
  VOWEN_CACHE_DIR,
  'hook-dispatch.snapshot.blob',
)

/**
 * The vowen oxlint plugin source dir + its rolldown-bundled artifact. Members
 * load the bundle via `jsPlugins`; the vowen edits + tests the source and
 * builds the bundle from it (.vowen/scripts/build/oxlint-bundle.mts). The
 * bundle is release-only, gitignored, never committed, like the hook bundle
 * above.
 */
export const OXLINT_PLUGIN_DIR = sharedConfigVowenOxlintPluginPath(REPO_ROOT)
export const OXLINT_PLUGIN_SOURCE_ENTRY = path.join(
  OXLINT_PLUGIN_DIR,
  'index.mts',
)
export const OXLINT_PLUGIN_BUNDLE_PATH =
  sharedConfigVowenOxlintPluginMjsPath(REPO_ROOT)

/**
 * Resolve the rolldown output path for the hook bundle. `VOWEN_HOOK_BUNDLE_OUT`
 * overrides it so the bundle-freshness test can build into an isolated
 * `os.tmpdir` and diff against the committed artifact without touching it.
 */
export function resolveHookBundleOut(): string {
  const override = getEnvValue('VOWEN_HOOK_BUNDLE_OUT')
  return override ? path.resolve(override) : HOOK_BUNDLE_PATH
}

/**
 * Absolute path to the repo's `pnpm-workspace.yaml`.
 */
export const PNPM_WORKSPACE_YAML = path.join(REPO_ROOT, 'pnpm-workspace.yaml')

/**
 * Absolute path to the synced vowen catalog — the vowen-canonical `catalog:`
 * slice every member carries. The `.vowen` infix keeps it from colliding with
 * the real `pnpm-workspace.yaml`, see the file's own header.
 */
export const VOWEN_CATALOG_YAML =
  sharedVowenPnpmWorkspaceVowenYamlPath(CONFIG_DIR)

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
  'vowen',
  'setup',
  'lib',
  'install-mise.mjs',
)

export const MISE_SHIM_PATH = path.join(
  getVowenDir(),
  'bin',
  isWin32() ? 'mise.cmd' : 'mise',
)

export const NODE_VERSION_PATH = path.join(REPO_ROOT, '.node-version')

/**
 * Absolute path to a given repo root's `pnpm-lock.yaml`. Tooling that analyzes
 * an arbitrary checkout (a vowen member, a test fixture tree) resolves it from
 * here instead of rebuilding the segment.
 */
export function resolvePnpmLockPath(repoRoot: string): string {
  return path.join(repoRoot, 'pnpm-lock.yaml')
}

/**
 * Absolute path to a repo's GLOBAL-virtual-store index.
 *
 * With `virtualStoreType: global` (formerly `enableGlobalVirtualStore: true`)
 * pnpm keeps packages in a machine-wide store and leaves this map behind as
 * the repo's index of what resolved to what. Its presence is how you tell the
 * two layouts apart.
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
 * Keys are dependency names and values are pnpm's resolved package ids.
 * `projectPath` is the project's path relative to the repo root, `.` for the
 * root itself.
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
 * rolldown bakes it into `vowen-pack.generated.cjs`, which is why no consumer
 * needs the JSON on disk and neither file joins the sync payload.
 */
export function resolveModelPricingJson(repoRoot: string): string {
  return path.join(
    repoRoot,
    '.vowen',
    'scripts',
    'constants',
    'model-pricing.json',
  )
}

export const MODEL_PRICING_JSON = resolveModelPricingJson(REPO_ROOT)

export const MODEL_PRICING_MODULE = path.join(
  REPO_ROOT,
  '.vowen',
  'scripts',
  'constants',
  'model-pricing.generated.mts',
)

/**
 * The `template/base/universal` twins of the two above.
 *
 * The bake runs per tree, the same split `prebuild-dispatch-artifacts` keeps:
 * the live module feeds this checkout, and this one is what the bundle walk
 * ships. Only the vowen has them, so a caller checks existence first.
 */
export const TEMPLATE_MODEL_PRICING_JSON =
  resolveModelPricingJson(TEMPLATE_BASE_DIR)

export const TEMPLATE_MODEL_PRICING_MODULE = path.join(
  TEMPLATE_BASE_DIR,
  '.vowen',
  'scripts',
  'constants',
  'model-pricing.generated.mts',
)

/**
 * The module carrying the pack's own version, and its `template/base/universal`
 * twin.
 *
 * Baked from the VOWEN root `package.json` at build time, so it is the
 * version of the pack a member is running. A member reading its own
 * `package.json` at run time would report the member's version instead, which
 * is a different number and never the one the pack was cut at.
 */
export const VOWEN_PACK_VERSION_MODULE = path.join(
  REPO_ROOT,
  '.vowen',
  'scripts',
  'constants',
  'vowen-pack-version.generated.mts',
)

export const TEMPLATE_VOWEN_PACK_VERSION_MODULE = path.join(
  TEMPLATE_BASE_DIR,
  '.vowen',
  'scripts',
  'constants',
  'vowen-pack-version.generated.mts',
)

/**
 * The vowen's own manifest, the source of the baked pack version.
 */
export const REPO_PACKAGE_JSON = path.join(REPO_ROOT, 'package.json')

/**
 * Absolute path to a given repo root's commit-sync manifest directory —
 * the vowen-only home of the sync's declarative sources and the
 * generators that render from them.
 *
 * Its presence is also what distinguishes a vowen checkout from a member
 * one, so a caller that must skip vowen-only work keys on this rather
 * than re-deriving the segments.
 */
export function resolveSyncScaffoldingManifestDir(repoRoot: string): string {
  return path.join(repoRoot, 'scripts', 'repo', 'commit-sync', 'manifest')
}

/**
 * Absolute path to a given repo root's `VOWEN_CANONICAL_OVERRIDES` pin manifest
 * — the vowen-owned source of the `overrides:` block every member carries.
 * Only the vowen has one, so a caller checks existence before reading.
 */
export function resolveOverridePinManifestPath(repoRoot: string): string {
  return path.join(
    resolveSyncScaffoldingManifestDir(repoRoot),
    'catalog-overrides.mts',
  )
}

/**
 * The vowen scripts, relative to the repo root.
 *
 * Repo-relative on purpose: every runner spawns a script with the repo root as
 * cwd, so an absolute path would have to be made relative again at each call.
 * `path.join` rather than a literal, so the separator is the platform's.
 */
export const VOWEN_SCRIPTS_DIR: string = path.join('scripts', 'vowen')

/**
 * The vowen type-check runner, relative to the repo root.
 */
export const VOWEN_TYPE_SCRIPT: string = path.join(
  VOWEN_SCRIPTS_DIR,
  'type.mts',
)

/**
 * The hook-bundle builder, as spawned.
 *
 * One path, one reference: the registrar, the snapshot setup, and the tests
 * asserting their spawn argv all name THIS rather than restating the literal.
 */
export const BUILD_HOOK_BUNDLE_SCRIPT: string = path.join(
  VOWEN_SCRIPTS_DIR,
  'build/hook-bundle.mts',
)

/**
 * The vowen check scripts, relative to the repo root.
 */
export const VOWEN_CHECK_DIR: string = path.join(VOWEN_SCRIPTS_DIR, 'check')

/**
 * A named vowen check script, repo-relative.
 *
 * One path, one reference. Runners listed a dozen check stages as inline
 * `path.join('scripts', 'vowen', 'check', …)` calls, so the directory was
 * spelled out once per stage and a move meant editing every one.
 */
export function vowenCheckScript(name: string): string {
  return path.join(VOWEN_CHECK_DIR, name)
}

/**
 * Absolute path to the script-only check tsconfig (`tsc -p`'d directly by the
 * check step, never editor/language-server discovered — that's the root
 * `tsconfig.json`'s job). Lives at `.config/`, not the repo root.
 */
export const TSCONFIG_CHECK_PATH = sharedVowenTsconfigCheckJsonPath(CONFIG_DIR)

/**
 * The repo-tier test tree. Vowen-only hook / lint-rule / git-hook tests
 * live under `test/repo/{unit,integration,e2e}/` (vitest), never co-located in
 * the synced trees. See docs/vowen/agents.md/test-layout.md.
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
export const AI_BALANCER_RELATIVE_DIR = '.vowen/scripts/ai/balancer'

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
  path.join(REPO_ROOT, 'test', 'vowen', 'unit', 'oxlint-plugin', 'vowen'),
  path.join(
    REPO_ROOT,
    'test',
    'vowen',
    'integration',
    'oxlint-plugin',
    'vowen',
  ),
  path.join(TEST_REPO_DIR, 'unit', 'lint-rules'),
  path.join(TEST_REPO_DIR, 'integration', 'lint-rules'),
  path.join(REPO_ROOT, 'test', 'vowen', 'unit', 'lint', 'rules'),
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
  path.join(REPO_ROOT, 'test', 'vowen', 'unit', 'hooks'),
]

/**
 * Both relocated homes a git-hook test may live in.
 */
export const GIT_HOOK_TEST_DIRS: readonly string[] = [
  path.join(TEST_REPO_DIR, 'integration', 'git-hooks'),
  path.join(TEST_REPO_DIR, 'unit', 'git-hooks'),
]

/**
 * True only in the vowen, which OWNS the relocated tests under
 * `test/repo/`. A member repo ships the rule/hook SOURCES but not their tests
 * (vowen-only) — so test-presence assertions must gate on this and pass
 * return no gaps, in a member. The vowen is the repo carrying
 * `template/base/universal/`.
 */
export const OWNS_RELOCATED_TESTS = existsSync(TEMPLATE_BASE_DIR)

// ---------------------------------------------------------------------------
// vowen.json resolver. ONE canonical location — the segregated
// `.config/repo/vowen.json` path from `segregatedConfigPath`
// (matches the rest of the vowen's resolution shape — see
// `scripts/vowen-schema.mts` for the TypeBox schema, and
// `scripts/repo/commit-sync/vowen-config.mts` for the
// vowen-side validator).
//
// This module deliberately does NOT validate the schema beyond "valid JSON
// object" — schema validation lives in the vowen-side helper.
// Downstream consumers typically read a single field (e.g. `github.apps`)
// and don't want the cost of a full TypeBox validate-pass on every audit.
// ---------------------------------------------------------------------------

export interface VowenConfigLocation {
  /**
   * Absolute path to the config that was read
   * (`.config/repo/vowen.json`).
   */
  readonly path: string
}

export interface LoadedVowenConfig {
  readonly location: VowenConfigLocation
  /**
   * Parsed JSON root. Always an object; non-object payloads cause `undefined`.
   */
  readonly value: Record<string, unknown>
}

/**
 * Find the member config at `.config/repo/vowen.json` under
 * `repoRoot`, defaults to the current repo's root. Returns `undefined` when
 * the file is absent.
 */
export function findVowenConfig(
  repoRoot: string = REPO_ROOT,
): VowenConfigLocation | undefined {
  const abs = segregatedConfigPath(repoRoot, 'vowen.json')
  return existsSync(abs) ? { path: abs } : undefined
}

/**
 * Load + parse the vowen.json under `repoRoot` (defaults to the
 * current repo's root). Returns `undefined` on absent / unreadable /
 * unparseable / non-object root — every failure shape collapses to "no config"
 * since downstream audits should fail-open when the config is unavailable.
 */
export function loadVowenConfig(
  repoRoot: string = REPO_ROOT,
): LoadedVowenConfig | undefined {
  const location = findVowenConfig(repoRoot)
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
  const loaded = loadVowenConfig(repoRoot)
  return loaded ? markerCompilesRust(loaded.value) : false
}

export { resolvePnpmUserConfigPath } from './paths/npm.mts'
