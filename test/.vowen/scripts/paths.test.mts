import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  AI_BALANCER_RELATIVE_DIR,
  ATA_VALIDATORS_PATH,
  ATA_VALIDATORS_REL,
  BALANCER_PROXY_PATH,
  BALANCER_PROXY_RELATIVE_PATH,
  BROWSER_JEV_SOURCE_DIR,
  BROWSER_JEV_SOURCE_RELATIVE_DIR,
  BUILD_HOOK_BUNDLE_SCRIPT,
  CATALOG_VOWEN_HOOKS_DIR,
  CLAUDE_ACCOUNT_CONFIG,
  CLAUDE_HOME,
  CLAUDE_SETTINGS_JSON,
  CLAUDE_USER_SETTINGS,
  CODEX_HOME,
  COMPILE_CACHE_DIR,
  CONFIG_DIR,
  CONFIG_REPO_DIR,
  CONFIG_VOWEN_AGENT_BROWSER_DIR,
  CONFIG_VOWEN_DIR,
  COVERAGE_CHILDREN_RAW_DIR,
  COVERAGE_DIR,
  COVERAGE_FINAL_CHILDREN_PATH,
  COVERAGE_FINAL_ENFORCERS_PATH,
  COVERAGE_FINAL_ISOLATED_PATH,
  COVERAGE_FINAL_MAIN_PATH,
  COVERAGE_FINAL_PATH,
  COVERAGE_SCRATCH_DIR,
  COVERAGE_SCRATCH_VITEST_DIR,
  COVERAGE_SUMMARY_PATH,
  DISPATCH_DIR,
  DISPATCH_ENTRY_PATH,
  DISPATCH_MANIFEST_PATH,
  DISPATCH_TABLE_EXCLUDED_PATH,
  DISPATCH_TABLE_PATH,
  DISPATCH_TABLE_SNAPSHOT_PATH,
  DIST_DIR,
  EXCLUDED_BUNDLE_PATH,
  FIRECONNECT_HOME,
  GIT_HOOK_TEST_DIRS,
  HOOK_BUNDLE_PATH,
  HOOK_SNAPSHOT_BLOB_PATH,
  HOOK_TEST_DIRS,
  HOOK_VALIDATORS_PATH,
  LINT_RULE_TEST_DIRS,
  LOCKSTEP_SCHEMA,
  MISE_INSTALLER_PATH,
  MISE_SHIM_PATH,
  MODEL_PRICING_JSON,
  MODEL_PRICING_MODULE,
  NODE_MODULES_DIR,
  NODE_VERSION_PATH,
  NOTION_BACKUPS_DIR,
  OPENCODE_HOME,
  OWNS_RELOCATED_TESTS,
  OXLINT_PLUGIN_BUNDLE_PATH,
  OXLINT_PLUGIN_DIR,
  OXLINT_PLUGIN_SOURCE_ENTRY,
  PACKAGE_JSON,
  PNPM_LOCK,
  PNPM_WORKSPACE_YAML,
  REPO_CACHE_DIR,
  REPO_PACKAGE_JSON,
  REPO_ROOT,
  SECURITY_TOOLS_INSTALL_PATH,
  SETTINGS_LOCAL_RELATIVE_PATH,
  SNAPSHOT_BUNDLE_PATH,
  TEMPLATE_BASE_DIR,
  TEMPLATE_MODEL_PRICING_JSON,
  TEMPLATE_MODEL_PRICING_MODULE,
  TEMPLATE_VOWEN_PACK_VERSION_MODULE,
  TEST_REPO_DIR,
  TONE_SETTINGS_PATH,
  TOOL_CACHE_DIR,
  TSCONFIG_CHECK_PATH,
  TYPECHECK_CACHE_DIR,
  VOWEN_CACHE_DIR,
  VOWEN_CATALOG_YAML,
  VOWEN_CHECK_DIR,
  VOWEN_HOOKS_DIR,
  VOWEN_HOOK_INDEX_PATH,
  VOWEN_PACK_VERSION_MODULE,
  VOWEN_REPORTS_DIR,
  VOWEN_SCRIPTS_DIR,
  VOWEN_TYPE_SCRIPT,
  XDG_DATA_HOME,
  clearPath,
  coordinationStateRoot,
  findVowenConfig,
  getOsTmpDir,
  getVowenDir,
  getVowenHomePath,
  getVowenRepoClonesDir,
  getVowenStateDbPath,
  isGlobalVirtualStore,
  loadVowenConfig,
  lockstepManifestCandidates,
  markerCompilesRust,
  nodeModulesBinPath,
  readInstalledDependencyIds,
  repoCompilesRust,
  resolveActiveRunDir,
  resolveClaudeProjectsDir,
  resolveCodexHome,
  resolveGhTokenStampPath,
  resolveGuardEventsDir,
  resolveHookBundleOut,
  resolveModelPricingJson,
  resolveOverridePinManifestPath,
  resolvePackageJsonPath,
  resolvePnpmLockPath,
  resolvePnpmPackageMapPath,
  resolvePnpmUserConfigPath,
  resolvePnpmVirtualStoreDir,
  resolveRepoRoot,
  resolveSyncScaffoldingManifestDir,
  segregatedConfigPath,
  setPath,
  vowenCheckScript,
} from '../../../.vowen/scripts/paths.mts'

const PATHS_MODULE_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/paths.mts', import.meta.url),
)
const PATHS_MODULE_URL = pathToFileURL(PATHS_MODULE_PATH).href

function writeRepoFile(root: string, rel: string, content: string): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

test('static path constants and re-exports derive from canonical roots', () => {
  assert.equal(typeof REPO_ROOT, 'string')
  assert.equal(resolveRepoRoot(), REPO_ROOT)
  assert.equal(
    BROWSER_JEV_SOURCE_DIR,
    path.join(REPO_ROOT, BROWSER_JEV_SOURCE_RELATIVE_DIR),
  )
  assert.equal(
    TONE_SETTINGS_PATH,
    path.join(getVowenHomePath(), 'config', 'tone.json'),
  )
  assert.equal(CLAUDE_USER_SETTINGS, path.join(CLAUDE_HOME, 'settings.json'))
  assert.equal(typeof CLAUDE_ACCOUNT_CONFIG, 'string')
  assert.equal(typeof OPENCODE_HOME, 'string')
  assert.equal(typeof XDG_DATA_HOME, 'string')
  assert.equal(typeof VOWEN_REPORTS_DIR, 'string')
  assert.equal(typeof getVowenStateDbPath('vowen'), 'string')
  assert.equal(typeof getVowenRepoClonesDir(), 'string')
  assert.equal(typeof getOsTmpDir(), 'string')
  assert.equal(
    resolvePnpmUserConfigPath('linux', '/tmp/home'),
    path.join('/tmp/home', '.config', 'pnpm', 'config.yaml'),
  )

  assert.equal(FIRECONNECT_HOME, path.join(os.homedir(), '.fireconnect'))
  assert.equal(typeof CODEX_HOME, 'string')
  assert.equal(typeof TEMPLATE_BASE_DIR, 'string')
  assert.equal(OWNS_RELOCATED_TESTS, existsSync(TEMPLATE_BASE_DIR))

  assert.equal(CONFIG_DIR, path.join(REPO_ROOT, '.config'))
  assert.equal(CONFIG_VOWEN_DIR, path.join(CONFIG_DIR, 'vowen'))
  assert.equal(CONFIG_REPO_DIR, path.join(CONFIG_DIR, 'repo'))
  assert.equal(
    CONFIG_VOWEN_AGENT_BROWSER_DIR,
    path.join(CONFIG_VOWEN_DIR, 'agent-browser'),
  )
  assert.equal(
    LOCKSTEP_SCHEMA,
    path.join(CONFIG_VOWEN_DIR, 'lockstep.schema.json'),
  )
  assert.equal(NODE_MODULES_DIR, path.join(REPO_ROOT, 'node_modules'))
  assert.ok(NOTION_BACKUPS_DIR.endsWith('notion-backups'))
  assert.equal(
    COMPILE_CACHE_DIR,
    path.join(getOsTmpDir(), 'socket', 'compile-cache'),
  )
  assert.equal(TYPECHECK_CACHE_DIR, path.join(VOWEN_CACHE_DIR, 'typecheck'))
  assert.equal(REPO_CACHE_DIR, path.join(TOOL_CACHE_DIR, 'repo'))

  assert.equal(
    COVERAGE_FINAL_MAIN_PATH,
    path.join(COVERAGE_DIR, 'coverage-final.main.json'),
  )
  assert.equal(
    COVERAGE_FINAL_ISOLATED_PATH,
    path.join(COVERAGE_DIR, 'coverage-final.isolated.json'),
  )
  assert.equal(
    COVERAGE_FINAL_ENFORCERS_PATH,
    path.join(COVERAGE_DIR, 'coverage-final.enforcers.json'),
  )
  assert.equal(
    COVERAGE_FINAL_CHILDREN_PATH,
    path.join(COVERAGE_DIR, 'coverage-final.children.json'),
  )
  assert.equal(
    COVERAGE_FINAL_PATH,
    path.join(COVERAGE_DIR, 'coverage-final.json'),
  )
  assert.equal(
    COVERAGE_SUMMARY_PATH,
    path.join(COVERAGE_DIR, 'coverage-summary.json'),
  )
  assert.equal(
    COVERAGE_SCRATCH_VITEST_DIR,
    path.join(COVERAGE_SCRATCH_DIR, 'vitest'),
  )
  assert.equal(
    COVERAGE_CHILDREN_RAW_DIR,
    path.join(COVERAGE_SCRATCH_DIR, 'children-raw'),
  )

  assert.equal(
    CLAUDE_SETTINGS_JSON,
    path.join(REPO_ROOT, '.claude', 'settings.json'),
  )
  assert.equal(
    CATALOG_VOWEN_HOOKS_DIR,
    path.join(REPO_ROOT, 'packages', 'ai', 'catalog', 'hooks', 'vowen'),
  )
  assert.equal(DISPATCH_DIR, path.join(VOWEN_HOOKS_DIR, '_shared'))
  assert.equal(
    DISPATCH_TABLE_PATH,
    path.join(DISPATCH_DIR, 'dispatch-table.generated.mts'),
  )
  assert.equal(
    DISPATCH_TABLE_SNAPSHOT_PATH,
    path.join(DISPATCH_DIR, 'dispatch-table.snapshot.generated.mts'),
  )
  assert.equal(
    DISPATCH_TABLE_EXCLUDED_PATH,
    path.join(DISPATCH_DIR, 'dispatch-table.excluded.generated.mts'),
  )
  assert.equal(
    EXCLUDED_BUNDLE_PATH,
    path.join(DIST_DIR, 'vowen-pack.excluded.generated.cjs'),
  )
  assert.equal(
    SECURITY_TOOLS_INSTALL_PATH,
    path.join(REPO_ROOT, 'scripts', 'vowen', 'setup', 'security', 'tools.mts'),
  )
  assert.equal(
    DISPATCH_MANIFEST_PATH,
    path.join(VOWEN_HOOKS_DIR, '_shared', 'dispatch-manifest.generated.json'),
  )
  assert.equal(
    HOOK_VALIDATORS_PATH,
    path.join(DISPATCH_DIR, 'validators.generated.mts'),
  )
  assert.equal(ATA_VALIDATORS_PATH, path.join(REPO_ROOT, ATA_VALIDATORS_REL))
  assert.equal(
    DISPATCH_ENTRY_PATH,
    path.join(DISPATCH_DIR, 'dispatch-entry.mts'),
  )
  assert.equal(
    SNAPSHOT_BUNDLE_PATH,
    path.join(DIST_DIR, 'vowen-pack.snapshot.generated.cjs'),
  )
  assert.equal(
    HOOK_SNAPSHOT_BLOB_PATH,
    path.join(VOWEN_CACHE_DIR, 'hook-dispatch.snapshot.blob'),
  )
  assert.equal(
    VOWEN_HOOK_INDEX_PATH,
    path.join(path.dirname(DIST_DIR), 'index.cjs'),
  )
  assert.equal(
    HOOK_BUNDLE_PATH,
    path.join(DIST_DIR, 'vowen-pack.generated.cjs'),
  )
  assert.equal(
    OXLINT_PLUGIN_SOURCE_ENTRY,
    path.join(OXLINT_PLUGIN_DIR, 'index.mts'),
  )
  assert.equal(typeof OXLINT_PLUGIN_BUNDLE_PATH, 'string')
  assert.equal(PNPM_WORKSPACE_YAML, path.join(REPO_ROOT, 'pnpm-workspace.yaml'))
  assert.equal(typeof VOWEN_CATALOG_YAML, 'string')
  assert.equal(PACKAGE_JSON, path.join(REPO_ROOT, 'package.json'))
  assert.equal(REPO_PACKAGE_JSON, path.join(REPO_ROOT, 'package.json'))
  assert.equal(
    MISE_INSTALLER_PATH,
    path.join(
      REPO_ROOT,
      'scripts',
      'vowen',
      'setup',
      'lib',
      'install-mise.mjs',
    ),
  )
  assert.ok(MISE_SHIM_PATH.endsWith(path.join('bin', 'mise')))
  assert.equal(NODE_VERSION_PATH, path.join(REPO_ROOT, '.node-version'))
  assert.equal(PNPM_LOCK, path.join(REPO_ROOT, 'pnpm-lock.yaml'))
  assert.equal(
    MODEL_PRICING_JSON,
    path.join(
      REPO_ROOT,
      '.vowen',
      'scripts',
      'constants',
      'model-pricing.json',
    ),
  )
  assert.equal(
    MODEL_PRICING_MODULE,
    path.join(
      REPO_ROOT,
      '.vowen',
      'scripts',
      'constants',
      'model-pricing.generated.mts',
    ),
  )
  assert.equal(
    TEMPLATE_MODEL_PRICING_JSON,
    path.join(
      TEMPLATE_BASE_DIR,
      '.vowen',
      'scripts',
      'constants',
      'model-pricing.json',
    ),
  )
  assert.equal(
    TEMPLATE_MODEL_PRICING_MODULE,
    path.join(
      TEMPLATE_BASE_DIR,
      '.vowen',
      'scripts',
      'constants',
      'model-pricing.generated.mts',
    ),
  )
  assert.equal(
    VOWEN_PACK_VERSION_MODULE,
    path.join(
      REPO_ROOT,
      '.vowen',
      'scripts',
      'constants',
      'vowen-pack-version.generated.mts',
    ),
  )
  assert.equal(
    TEMPLATE_VOWEN_PACK_VERSION_MODULE,
    path.join(
      TEMPLATE_BASE_DIR,
      '.vowen',
      'scripts',
      'constants',
      'vowen-pack-version.generated.mts',
    ),
  )

  assert.equal(VOWEN_SCRIPTS_DIR, path.join('scripts', 'vowen'))
  assert.equal(VOWEN_TYPE_SCRIPT, path.join(VOWEN_SCRIPTS_DIR, 'type.mts'))
  assert.equal(
    BUILD_HOOK_BUNDLE_SCRIPT,
    path.join(VOWEN_SCRIPTS_DIR, 'build/hook-bundle.mts'),
  )
  assert.equal(VOWEN_CHECK_DIR, path.join(VOWEN_SCRIPTS_DIR, 'check'))
  assert.equal(typeof TSCONFIG_CHECK_PATH, 'string')
  assert.equal(TEST_REPO_DIR, path.join(REPO_ROOT, 'test', 'repo'))
  assert.equal(AI_BALANCER_RELATIVE_DIR, '.vowen/scripts/ai/balancer')
  assert.equal(
    BALANCER_PROXY_RELATIVE_PATH,
    '.vowen/scripts/ai/balancer/proxy.mts',
  )
  assert.equal(
    BALANCER_PROXY_PATH,
    path.join(REPO_ROOT, BALANCER_PROXY_RELATIVE_PATH),
  )
  assert.equal(SETTINGS_LOCAL_RELATIVE_PATH, '.claude/settings.local.json')
  assert.equal(LINT_RULE_TEST_DIRS.length, 5)
  assert.equal(HOOK_TEST_DIRS.length, 5)
  assert.equal(GIT_HOOK_TEST_DIRS.length, 2)
  assert.equal(markerCompilesRust({ build: { type: 'rust' } }), true)
})

test('pure path resolver helpers return expected locations', t => {
  const customHome = path.join('/tmp', 'fake-home')
  const customRepo = path.join('/tmp', 'fake-repo')

  const prevCodexHome = process.env['CODEX_HOME']
  t.after(() => {
    if (prevCodexHome === undefined) {
      delete process.env['CODEX_HOME']
    } else {
      process.env['CODEX_HOME'] = prevCodexHome
    }
  })

  delete process.env['CODEX_HOME']
  assert.equal(resolveCodexHome(), path.join(os.homedir(), '.codex'))
  assert.equal(
    resolveCodexHome(customHome, ''),
    path.join(customHome, '.codex'),
  )
  assert.equal(resolveCodexHome(customHome, '/custom/codex'), '/custom/codex')
  process.env['CODEX_HOME'] = '/env/codex'
  assert.equal(resolveCodexHome(), '/env/codex')

  assert.equal(
    resolveClaudeProjectsDir(customHome),
    path.join(customHome, '.claude', 'projects'),
  )
  assert.equal(
    resolveGhTokenStampPath(customHome),
    path.join(customHome, '.claude', 'gh-token-issued-at'),
  )
  assert.equal(
    resolveActiveRunDir(customHome),
    path.join(
      customHome,
      '.claude',
      'hooks',
      'stale-process-sweeper',
      'active-runs',
    ),
  )
  assert.equal(
    resolveGuardEventsDir(customRepo),
    path.join(customRepo, '.cache', 'vowen', 'guard-events'),
  )
  assert.equal(
    segregatedConfigPath(customRepo, 'vowen.json'),
    path.join(customRepo, '.config', 'repo', 'vowen.json'),
  )
  assert.deepEqual(lockstepManifestCandidates(customRepo), [
    path.join(customRepo, 'lockstep.json'),
    path.join(customRepo, '.config', 'repo', 'lockstep.json'),
  ])

  const tempToolDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-coord-'))
  t.after(() => {
    clearPath('socket-tool-cache-dir')
    rmSync(tempToolDir, { recursive: true, force: true })
  })
  setPath('socket-tool-cache-dir', tempToolDir)
  assert.equal(getVowenDir(), tempToolDir)
  assert.ok(
    coordinationStateRoot(customRepo).startsWith(
      path.join(tempToolDir, 'coordination'),
    ),
  )

  assert.equal(
    nodeModulesBinPath('oxlint'),
    path.join(NODE_MODULES_DIR, '.bin', 'oxlint'),
  )
  assert.equal(
    resolvePackageJsonPath(customRepo),
    path.join(customRepo, 'package.json'),
  )
  assert.equal(
    resolvePnpmLockPath(customRepo),
    path.join(customRepo, 'pnpm-lock.yaml'),
  )
  assert.equal(
    resolvePnpmPackageMapPath(customRepo),
    path.join(customRepo, 'node_modules', '.package-map.json'),
  )
  assert.equal(
    resolvePnpmVirtualStoreDir(customRepo),
    path.join(customRepo, 'node_modules', '.pnpm'),
  )
  assert.equal(
    resolveModelPricingJson(customRepo),
    path.join(
      customRepo,
      '.vowen',
      'scripts',
      'constants',
      'model-pricing.json',
    ),
  )
  assert.equal(
    resolveSyncScaffoldingManifestDir(customRepo),
    path.join(customRepo, 'scripts', 'repo', 'commit-sync', 'manifest'),
  )
  assert.equal(
    resolveOverridePinManifestPath(customRepo),
    path.join(
      customRepo,
      'scripts',
      'repo',
      'commit-sync',
      'manifest',
      'catalog-overrides.mts',
    ),
  )
  assert.equal(
    vowenCheckScript('lint.mts'),
    path.join(VOWEN_CHECK_DIR, 'lint.mts'),
  )
})

test('resolveHookBundleOut respects VOWEN_HOOK_BUNDLE_OUT override', t => {
  const prev = process.env['VOWEN_HOOK_BUNDLE_OUT']
  t.after(() => {
    if (prev === undefined) {
      delete process.env['VOWEN_HOOK_BUNDLE_OUT']
    } else {
      process.env['VOWEN_HOOK_BUNDLE_OUT'] = prev
    }
  })

  delete process.env['VOWEN_HOOK_BUNDLE_OUT']
  assert.equal(resolveHookBundleOut(), HOOK_BUNDLE_PATH)

  process.env['VOWEN_HOOK_BUNDLE_OUT'] = 'tmp/custom-bundle.cjs'
  assert.equal(resolveHookBundleOut(), path.resolve('tmp/custom-bundle.cjs'))
})

test('isGlobalVirtualStore and readInstalledDependencyIds inspect .package-map.json', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-gvs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.equal(isGlobalVirtualStore(root), false)
  assert.equal(readInstalledDependencyIds(root), undefined)

  const mapPath = resolvePnpmPackageMapPath(root)
  mkdirSync(path.dirname(mapPath), { recursive: true })

  // Directory at map path triggers readFileSync error -> catch returns undefined.
  mkdirSync(mapPath)
  assert.equal(isGlobalVirtualStore(root), true)
  assert.equal(readInstalledDependencyIds(root), undefined)
  rmSync(mapPath, { recursive: true, force: true })

  // Malformed JSON -> undefined.
  writeFileSync(mapPath, '{bad-json', 'utf8')
  assert.equal(readInstalledDependencyIds(root), undefined)

  // Non-object root -> undefined.
  writeFileSync(mapPath, 'null', 'utf8')
  assert.equal(readInstalledDependencyIds(root), undefined)

  // Missing or invalid packages field -> undefined.
  writeFileSync(mapPath, JSON.stringify({ packages: null }), 'utf8')
  assert.equal(readInstalledDependencyIds(root), undefined)

  // Missing or invalid project entry -> undefined.
  writeFileSync(
    mapPath,
    JSON.stringify({ packages: { '.': 'not-an-object' } }),
    'utf8',
  )
  assert.equal(readInstalledDependencyIds(root), undefined)

  // Missing or invalid dependencies field -> undefined.
  writeFileSync(
    mapPath,
    JSON.stringify({ packages: { '.': { dependencies: null } } }),
    'utf8',
  )
  assert.equal(readInstalledDependencyIds(root), undefined)

  // Valid dependencies keep only string values on a null-prototype object.
  writeFileSync(
    mapPath,
    JSON.stringify({
      packages: {
        '.': {
          dependencies: {
            oxlint: 'oxlint@1.0.0',
            ignored: 42,
          },
        },
        'packages/app': {
          dependencies: {
            zod: 'zod@3.24.0',
          },
        },
      },
    }),
    'utf8',
  )

  const rootDeps = readInstalledDependencyIds(root)
  assert.ok(rootDeps)
  assert.equal(Object.getPrototypeOf(rootDeps), null)
  assert.equal(rootDeps['oxlint'], 'oxlint@1.0.0')
  assert.equal('ignored' in rootDeps, false)

  const appDeps = readInstalledDependencyIds(root, 'packages/app')
  assert.ok(appDeps)
  assert.equal(appDeps['zod'], 'zod@3.24.0')
})

test('findVowenConfig, loadVowenConfig, and repoCompilesRust handle all config shapes', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-cfg-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.equal(findVowenConfig(root), undefined)
  assert.equal(loadVowenConfig(root), undefined)
  assert.equal(repoCompilesRust(root), false)

  // Default repoRoot argument path.
  assert.equal(
    findVowenConfig()?.path,
    existsSync(segregatedConfigPath(REPO_ROOT, 'vowen.json'))
      ? segregatedConfigPath(REPO_ROOT, 'vowen.json')
      : undefined,
  )
  assert.equal(typeof repoCompilesRust(), 'boolean')

  const cfgPath = segregatedConfigPath(root, 'vowen.json')

  // Unreadable / directory at config path -> readFileSync catch returns undefined.
  mkdirSync(cfgPath, { recursive: true })
  assert.deepEqual(findVowenConfig(root), { path: cfgPath })
  assert.equal(loadVowenConfig(root), undefined)
  rmSync(cfgPath, { recursive: true, force: true })

  // Unreadable permissions (in case non-root).
  writeRepoFile(root, '.config/repo/vowen.json', '{"build":{"type":"rust"}}')
  chmodSync(cfgPath, 0o000)
  const unreadable = loadVowenConfig(root)
  chmodSync(cfgPath, 0o644)
  if (process.getuid?.() !== 0) {
    assert.equal(unreadable, undefined)
  }

  // Invalid JSON -> undefined.
  writeFileSync(cfgPath, '{not-json', 'utf8')
  assert.equal(loadVowenConfig(root), undefined)

  // Non-object JSON roots -> undefined.
  for (const raw of ['null', '[]', '"text"', '123']) {
    writeFileSync(cfgPath, raw, 'utf8')
    assert.equal(loadVowenConfig(root), undefined)
  }

  // Valid JSON without rust -> false.
  writeFileSync(cfgPath, JSON.stringify({ build: { type: 'js' } }), 'utf8')
  assert.deepEqual(loadVowenConfig(root), {
    location: { path: cfgPath },
    value: { build: { type: 'js' } },
  })
  assert.equal(repoCompilesRust(root), false)

  // Valid JSON with rust -> true.
  writeFileSync(cfgPath, JSON.stringify({ build: { type: 'rust' } }), 'utf8')
  assert.equal(repoCompilesRust(root), true)
})

test('module-load env and platform branches work in isolated child processes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-hooks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (process.env.MOCK_WIN32 === '1' && url.endsWith('/.vowen/scripts/constants/platform.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function isWin32() { return true }
          export function isDarwin() { return false }
          export function isPosix() { return false }
          export function getOs() { return 'win32' }
          export function getArch() { return 'x64' }
          export function getLibc() { return undefined }
          export function getTarget() { return 'win32-x64' }
        \`,
      }
    }
    if (process.env.MOCK_HOOK_SRC_MODE && url.endsWith('/.vowen/scripts/member/vowen-source-present.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function hasVowenHookSource(_repoRoot, hooksRoot) {
            const mode = process.env.MOCK_HOOK_SRC_MODE
            if (mode === 'catalog-only') {
              return typeof hooksRoot === 'string' && hooksRoot.includes('catalog')
            }
            if (mode === 'none') {
              return false
            }
            return true
          }
          export function hasOxlintRuleSource() { return false }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const runProbe = (extraEnv: Record<string, string | undefined>) => {
    const env = { ...process.env }
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) {
        delete env[k]
      } else {
        env[k] = v
      }
    }
    const script = `
      import * as p from ${JSON.stringify(PATHS_MODULE_URL)};
      console.log(JSON.stringify({
        scratch: p.COVERAGE_SCRATCH_DIR,
        hooksDir: p.VOWEN_HOOKS_DIR,
        catalogHooksDir: p.CATALOG_VOWEN_HOOKS_DIR,
        miseShim: p.MISE_SHIM_PATH,
        binOxlint: p.nodeModulesBinPath('oxlint'),
      }));
    `
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(hookPath).href,
        '--input-type=module',
        '-e',
        script,
      ],
      { encoding: 'utf8', env },
    )
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout.trim()) as {
      scratch: string
      hooksDir: string
      catalogHooksDir: string
      miseShim: string
      binOxlint: string
    }
  }

  // Case 1: Win32 + custom scratch + VOWEN_HOOKS_ROOT override.
  const customHooks = path.join(dir, 'custom-hooks')
  const customScratch = path.join(dir, 'custom-scratch')
  const win32Out = runProbe({
    MOCK_WIN32: '1',
    VOWEN_COVERAGE_SCRATCH_DIR: customScratch,
    VOWEN_HOOKS_ROOT: customHooks,
  })
  assert.equal(win32Out.scratch, customScratch)
  assert.equal(win32Out.hooksDir, path.resolve(customHooks))
  assert.ok(win32Out.miseShim.endsWith('mise.cmd'))
  assert.ok(win32Out.binOxlint.endsWith('oxlint.cmd'))

  // Case 2: No overrides, catalog-only hook sources -> falls back to CATALOG_VOWEN_HOOKS_DIR.
  const catalogOut = runProbe({
    MOCK_WIN32: undefined,
    MOCK_HOOK_SRC_MODE: 'catalog-only',
    VOWEN_COVERAGE_SCRATCH_DIR: undefined,
    VOWEN_HOOKS_ROOT: undefined,
  })
  assert.equal(
    catalogOut.scratch,
    path.join(os.tmpdir(), 'vowen-coverage-scratch'),
  )
  assert.equal(catalogOut.hooksDir, catalogOut.catalogHooksDir)

  // Case 3: No overrides, no hook sources anywhere -> falls back to CLAUDE_VOWEN_HOOKS_DIR.
  const noneOut = runProbe({
    MOCK_WIN32: undefined,
    MOCK_HOOK_SRC_MODE: 'none',
    VOWEN_COVERAGE_SCRATCH_DIR: undefined,
    VOWEN_HOOKS_ROOT: undefined,
  })
  assert.equal(
    noneOut.hooksDir,
    path.join(REPO_ROOT, '.claude', 'hooks', 'vowen'),
  )
})
