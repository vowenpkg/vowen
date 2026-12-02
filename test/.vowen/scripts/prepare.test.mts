import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SelfHealFinding } from '../../../.vowen/scripts/prepare/self-heal.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface PrepareMockState {
  activateManagedPnpm?: ((options?: { ci?: boolean }) => unknown) | undefined
  applyIterm2Preferences?:
    | ((options: { spec: unknown }) => Promise<Array<{ changed: boolean }>>)
    | undefined
  bakePackVersion?: (() => void) | undefined
  bakePricingModule?: (() => void) | undefined
  dispatchManifestIsCurrent?: (() => boolean) | undefined
  dispatchTableIsCurrent?: (() => boolean) | undefined
  getEnvValue?: ((key: string) => string | undefined) | undefined
  getUserHomeDir?: (() => string) | undefined
  hardenClaudeConfig?: (() => void) | undefined
  hasVowenHookSource?: ((repoRoot: string) => boolean) | undefined
  healCodexPluginHooks?: ((codexHome: string) => number) | undefined
  healSecurityLayer?:
    | ((
        findings: readonly SelfHealFinding[],
        runFn: (step: string, cmd: string, args: string[]) => Promise<boolean>,
      ) => Promise<string[]>)
    | undefined
  installPnpm?: (() => string) | undefined
  isCI?: (() => boolean) | undefined
  logs: LogEntry[]
  oxlintPluginBundlePath?: string | undefined
  probePackFreshness?: ((repoRoot: string) => void) | undefined
  readIterm2Spec?: (() => unknown) | undefined
  refreshPnpmShim?: ((binary: string) => void) | undefined
  repoRoot?: string | undefined
  resolveSelfHealFindings?:
    | ((config: {
        repoRoot: string
        tlsTrustBundlePath?: string | undefined
        tlsTrustStatePath?: string | undefined
        urlHandlerAppPath: string
      }) => SelfHealFinding[])
    | undefined
  selfHealPaths?:
    | ((homeDir: string) => {
        tlsTrustBundlePath: string
        tlsTrustStatePath: string
        urlHandlerAppPath: string
      })
    | undefined
  serviceIsInstalled?: (() => boolean) | undefined
  setOxlintPluginBundlePath?: ((value: string) => void) | undefined
  setRepoRoot?: ((value: string) => void) | undefined
  setupBalancerAliases?: ((repoRoot: string) => string[]) | undefined
  spawn?:
    | ((
        cmd: string,
        args: string[],
        options?: Record<string, unknown>,
      ) => Promise<unknown>)
    | undefined
  spawnWithRetry?:
    | ((
        cmd: string,
        args: string[],
        options?: Record<string, unknown>,
      ) => Promise<unknown>)
    | undefined
  writeAllAdapters?: ((repoRoot: string) => void) | undefined
  writeCodexHookConfig?: ((repoRoot: string) => void) | undefined
  writeMcpClientConfigs?: ((repoRoot: string) => void) | undefined
  writeSkillsMirror?: ((repoRoot: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.prepare.test.mocks')
const mockState: PrepareMockState = { logs: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const PREPARE_PATH = path.join(SCRIPTS_DIR, 'prepare.mts')
const PREPARE_URL = pathToFileURL(PREPARE_PATH).href
const MOCK_QUERY = '?prepare-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
const loggerProxy = {
  info(message) { state.logs.push({ level: 'info', message: String(message) }) },
  log(message) { state.logs.push({ level: 'log', message: String(message) }) },
  warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
  error(message) { state.logs.push({ level: 'error', message: String(message) }) },
  fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
}
export function getScriptLogger() { return loggerProxy }
export const scriptStdio = real.scriptStdio
`,
  ],
  [
    `${scriptUrl('env/ci.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function isCI() { return state.isCI ? state.isCI() : false }
`,
  ],
  [
    `${scriptUrl('env/rewire.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function getEnvValue(key) {
  return state.getEnvValue ? state.getEnvValue(key) : undefined
}
`,
  ],
  [
    `${scriptUrl('paths/runtime.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function getUserHomeDir() {
  return state.getUserHomeDir ? state.getUserHomeDir() : '/tmp/fake-home'
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export let REPO_ROOT = state.repoRoot ?? real.REPO_ROOT
export let OXLINT_PLUGIN_BUNDLE_PATH = state.oxlintPluginBundlePath ?? real.OXLINT_PLUGIN_BUNDLE_PATH
state.setRepoRoot = value => { REPO_ROOT = value }
state.setOxlintPluginBundlePath = value => { OXLINT_PLUGIN_BUNDLE_PATH = value }
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export async function spawn(cmd, args, options) {
  if (state.spawn) return state.spawn(cmd, args, options)
  return { code: 0 }
}
`,
  ],
  [
    `${scriptUrl('process/spawn-with-retry.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export async function spawnWithRetry(cmd, args, options) {
  if (state.spawnWithRetry) return state.spawnWithRetry(cmd, args, options)
  return { code: 0 }
}
`,
  ],
  [
    `${scriptUrl('check/dispatch-table-is-current.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function dispatchTableIsCurrent() {
  return state.dispatchTableIsCurrent ? state.dispatchTableIsCurrent() : true
}
export function dispatchManifestIsCurrent() {
  return state.dispatchManifestIsCurrent ? state.dispatchManifestIsCurrent() : true
}
`,
  ],
  [
    `${scriptUrl('member/vowen-source-present.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function hasVowenHookSource(repoRoot) {
  return state.hasVowenHookSource ? state.hasVowenHookSource(repoRoot) : true
}
`,
  ],
  [
    `${scriptUrl('gen/vowen-pack-version.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function bakePackVersion() { state.bakePackVersion?.() }
`,
  ],
  [
    `${scriptUrl('gen/model-pricing-module.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function bakePricingModule() { state.bakePricingModule?.() }
`,
  ],
  [
    `${scriptUrl('gen/agents-skills-mirror.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function writeSkillsMirror(repoRoot) { state.writeSkillsMirror?.(repoRoot) }
`,
  ],
  [
    `${scriptUrl('gen/harness-adapters.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function writeAllAdapters(repoRoot) { state.writeAllAdapters?.(repoRoot) }
`,
  ],
  [
    `${scriptUrl('mcp/config.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function writeCodexHookConfig(repoRoot) { state.writeCodexHookConfig?.(repoRoot) }
export function writeMcpClientConfigs(repoRoot) { state.writeMcpClientConfigs?.(repoRoot) }
`,
  ],
  [
    `${scriptUrl('prepare-cadence.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function probePackFreshness(repoRoot) { state.probePackFreshness?.(repoRoot) }
`,
  ],
  [
    `${scriptUrl('prepare/codex-plugin-hooks.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function healCodexPluginHooks(codexHome) {
  return state.healCodexPluginHooks ? state.healCodexPluginHooks(codexHome) : 0
}
`,
  ],
  [
    `${scriptUrl('prepare/self-heal.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function selfHealPaths(homeDir) {
  return state.selfHealPaths
    ? state.selfHealPaths(homeDir)
    : {
        tlsTrustBundlePath: homeDir + '/.vowen/tls-trust/ca-bundle.pem',
        tlsTrustStatePath: homeDir + '/.vowen/tls-trust/state.json',
        urlHandlerAppPath: homeDir + '/.vowen/app/vowen-url-handler',
      }
}
export function resolveSelfHealFindings(config) {
  return state.resolveSelfHealFindings ? state.resolveSelfHealFindings(config) : []
}
export async function healSecurityLayer(findings, runFn) {
  if (state.healSecurityLayer) return state.healSecurityLayer(findings, runFn)
  return []
}
`,
  ],
  [
    `${scriptUrl('setup/claude/run.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function main() { state.hardenClaudeConfig?.() }
`,
  ],
  [
    `${scriptUrl('setup/iterm2/run.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function readIterm2Spec() {
  return state.readIterm2Spec ? state.readIterm2Spec() : { version: 1 }
}
export async function applyIterm2Preferences(options) {
  return state.applyIterm2Preferences ? state.applyIterm2Preferences(options) : []
}
`,
  ],
  [
    `${scriptUrl('setup/seed-balancer-aliases.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function setupBalancerAliases(repoRoot) {
  return state.setupBalancerAliases ? state.setupBalancerAliases(repoRoot) : []
}
`,
  ],
  [
    `${scriptUrl('setup/lib/pnpm-path.mjs')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function activateManagedPnpm(options) {
  return state.activateManagedPnpm ? state.activateManagedPnpm(options) : undefined
}
`,
  ],
  [
    `${scriptUrl('setup/lib/install-pnpm.mjs')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function installPnpm() {
  return state.installPnpm ? state.installPnpm() : '/tmp/fake-pnpm'
}
`,
  ],
  [
    `${scriptUrl('setup/tools-purl-guard.mjs')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function refreshPnpmShim(binary) { state.refreshPnpmShim?.(binary) }
`,
  ],
  [
    `${scriptUrl('ai/balancer/service.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepare.test.mocks')]
export function serviceIsInstalled() {
  return state.serviceIsInstalled ? state.serviceIsInstalled() : true
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PREPARE_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const prepare = await import('../../../.vowen/scripts/prepare.mts')

function makeTempRepo(t: test.TestContext): {
  bundlePath: string
  homeDir: string
  repoDir: string
} {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-prepare-test-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repoDir = path.join(base, 'repo')
  const homeDir = path.join(base, 'home')
  const bundlePath = path.join(repoDir, '.vowen/dist/oxlint-plugin.js')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(homeDir, { recursive: true })
  mockState.setRepoRoot?.(repoDir)
  mockState.setOxlintPluginBundlePath?.(bundlePath)
  mockState.getUserHomeDir = () => homeDir
  return { bundlePath, homeDir, repoDir }
}

function withPlatform<T>(
  platform: NodeJS.Platform,
  fn: () => Promise<T>,
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', {
    configurable: true,
    enumerable: true,
    value: platform,
    writable: false,
  })
  return fn().finally(() => {
    Object.defineProperty(process, 'platform', original)
  })
}

test.beforeEach(() => {
  mockState.activateManagedPnpm = undefined
  mockState.applyIterm2Preferences = undefined
  mockState.bakePackVersion = undefined
  mockState.bakePricingModule = undefined
  mockState.dispatchManifestIsCurrent = undefined
  mockState.dispatchTableIsCurrent = undefined
  mockState.getEnvValue = undefined
  mockState.getUserHomeDir = undefined
  mockState.hardenClaudeConfig = undefined
  mockState.hasVowenHookSource = undefined
  mockState.healCodexPluginHooks = undefined
  mockState.healSecurityLayer = undefined
  mockState.installPnpm = undefined
  mockState.isCI = undefined
  mockState.logs.length = 0
  mockState.probePackFreshness = undefined
  mockState.readIterm2Spec = undefined
  mockState.refreshPnpmShim = undefined
  mockState.resolveSelfHealFindings = undefined
  mockState.selfHealPaths = undefined
  mockState.serviceIsInstalled = undefined
  mockState.setupBalancerAliases = undefined
  mockState.spawn = undefined
  mockState.spawnWithRetry = undefined
  mockState.writeAllAdapters = undefined
  mockState.writeCodexHookConfig = undefined
  mockState.writeMcpClientConfigs = undefined
  mockState.writeSkillsMirror = undefined
  process.exitCode = undefined
})

test('run dispatches to spawn or spawnWithRetry and logs errors', async () => {
  const calls: string[] = []
  mockState.spawn = async cmd => {
    calls.push(`spawn:${cmd}`)
  }
  mockState.spawnWithRetry = async (cmd, _args, options) => {
    calls.push(`retry:${cmd}:${String(options?.retries)}`)
  }

  assert.equal(await prepare.run('plain', 'node', ['a.mts']), true)
  assert.equal(
    await prepare.run('retried', 'node', ['b.mts'], { retries: 2 }),
    true,
  )
  assert.deepEqual(calls, ['spawn:node', 'retry:node:2'])

  mockState.spawn = async () => {
    throw new Error('boom')
  }
  assert.equal(await prepare.run('broken', 'node', ['c.mts']), false)
  assert.deepEqual(mockState.logs, [
    { level: 'error', message: 'broken failed: boom' },
  ])
})

test('reconcileHookDispatch skips when source missing or current, and rebuilds when stale', async () => {
  const spawnCalls: Array<{ args: string[]; retries: unknown }> = []
  mockState.spawnWithRetry = async (_cmd, args, options) => {
    spawnCalls.push({ args, retries: options?.retries })
  }

  mockState.hasVowenHookSource = () => false
  assert.equal(await prepare.reconcileHookDispatch(), true)
  assert.equal(spawnCalls.length, 0)

  mockState.hasVowenHookSource = () => true
  mockState.dispatchTableIsCurrent = () => true
  mockState.dispatchManifestIsCurrent = () => true
  assert.equal(await prepare.reconcileHookDispatch(), true)
  assert.equal(spawnCalls.length, 0)

  mockState.dispatchTableIsCurrent = () => false
  assert.equal(await prepare.reconcileHookDispatch(), true)
  assert.deepEqual(spawnCalls, [
    { args: ['.vowen/scripts/build/hook-bundle.mts'], retries: 1 },
  ])

  mockState.dispatchTableIsCurrent = () => true
  mockState.dispatchManifestIsCurrent = () => false
  mockState.spawnWithRetry = async () => {
    throw new Error('segfault')
  }
  assert.equal(await prepare.reconcileHookDispatch(), false)
  assert.equal(mockState.logs[0]?.level, 'error')
})

test('projectHarnessSurfaces runs projections, respects .mcp.json presence, and isolates errors', t => {
  const { repoDir } = makeTempRepo(t)
  const ran: string[] = []
  mockState.writeAllAdapters = root => ran.push(`adapters:${root}`)
  mockState.writeCodexHookConfig = root => ran.push(`codex:${root}`)
  mockState.writeMcpClientConfigs = root => ran.push(`mcp:${root}`)
  mockState.writeSkillsMirror = root => ran.push(`skills:${root}`)

  // Without .mcp.json, MCP client configs are skipped; uses REPO_ROOT by default.
  prepare.projectHarnessSurfaces()
  assert.deepEqual(ran, [
    `adapters:${repoDir}`,
    `codex:${repoDir}`,
    `skills:${repoDir}`,
  ])

  // With .mcp.json and failing steps, each failure warns independently.
  const otherRepo = path.join(path.dirname(repoDir), 'other-repo')
  mkdirSync(otherRepo, { recursive: true })
  writeFileSync(path.join(otherRepo, '.mcp.json'), '{}')
  mockState.writeAllAdapters = () => {
    throw new Error('adapters fail')
  }
  mockState.writeCodexHookConfig = () => {
    throw new Error('codex fail')
  }
  mockState.writeMcpClientConfigs = () => {
    throw new Error('mcp fail')
  }
  mockState.writeSkillsMirror = () => {
    throw new Error('skills fail')
  }

  prepare.projectHarnessSurfaces({ repoRoot: otherRepo })
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message: 'prepare: harness adapters skipped — adapters fail',
    },
    { level: 'warn', message: 'prepare: Codex hooks skipped — codex fail' },
    {
      level: 'warn',
      message: 'prepare: MCP client configs skipped — mcp fail',
    },
    {
      level: 'warn',
      message: 'prepare: skills mirror skipped — skills fail',
    },
  ])
})

test('ensureBalancerSupervised handles installed, throwing, and uninstalled states', async () => {
  const spawned: string[][] = []
  mockState.spawn = async (_cmd, args) => {
    spawned.push(args)
  }

  mockState.serviceIsInstalled = () => true
  await prepare.ensureBalancerSupervised()
  assert.equal(spawned.length, 0)

  mockState.serviceIsInstalled = () => {
    throw new Error('probe unsupported')
  }
  await prepare.ensureBalancerSupervised()
  assert.equal(spawned.length, 0)

  mockState.serviceIsInstalled = () => false
  await prepare.ensureBalancerSupervised()
  assert.deepEqual(spawned, [
    ['.vowen/scripts/ai/balancer/service/index.mts', 'install'],
  ])
})

test('setupBalancerAliasesNow logs when aliases are seeded and warns on failure', t => {
  makeTempRepo(t)

  mockState.setupBalancerAliases = () => []
  prepare.setupBalancerAliasesNow()
  assert.equal(mockState.logs.length, 0)

  mockState.setupBalancerAliases = () => ['fast', 'smart']
  prepare.setupBalancerAliasesNow()
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message:
        'prepare: seeded 2 balancer alias(es) into .claude/settings.local.json.',
    },
  ])

  mockState.logs.length = 0
  mockState.setupBalancerAliases = () => {
    throw new Error('readonly')
  }
  prepare.setupBalancerAliasesNow()
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message: 'prepare: balancer alias seed skipped — readonly',
    },
  ])
})

test('applyHostClientConfigNow skips CI, handles non-darwin, logs iTerm2 changes, and catches errors', async () => {
  let claudeCalls = 0
  let itermCalls = 0
  mockState.hardenClaudeConfig = () => {
    claudeCalls += 1
  }
  mockState.applyIterm2Preferences = async () => {
    itermCalls += 1
    return [{ changed: true }, { changed: false }]
  }

  mockState.isCI = () => true
  await prepare.applyHostClientConfigNow()
  assert.equal(claudeCalls, 0)
  assert.equal(itermCalls, 0)

  mockState.isCI = () => false
  await withPlatform('linux', async () => {
    await prepare.applyHostClientConfigNow()
  })
  assert.equal(claudeCalls, 1)
  assert.equal(itermCalls, 0)

  await withPlatform('darwin', async () => {
    await prepare.applyHostClientConfigNow()
    assert.deepEqual(mockState.logs, [
      { level: 'log', message: 'prepare: set 1 iTerm2 preference(s).' },
    ])

    mockState.logs.length = 0
    mockState.applyIterm2Preferences = async () => [{ changed: false }]
    await prepare.applyHostClientConfigNow()
    assert.equal(mockState.logs.length, 0)

    mockState.hardenClaudeConfig = () => {
      throw new Error('claude err')
    }
    mockState.readIterm2Spec = () => {
      throw new Error('iterm err')
    }
    await prepare.applyHostClientConfigNow()
    assert.deepEqual(mockState.logs, [
      { level: 'warn', message: 'prepare: Claude config skipped — claude err' },
      {
        level: 'warn',
        message: 'prepare: iTerm2 preferences skipped — iterm err',
      },
    ])
  })
})

test('healSecurityLayerNow logs findings, invokes healSecurityLayer, and warns on failure', async t => {
  makeTempRepo(t)
  const healedFindings: SelfHealFinding[][] = []
  mockState.resolveSelfHealFindings = () => [
    { detail: 'url handler missing', script: 's1.mts', step: 'url' },
    { detail: 'tls bundle missing', script: 's2.mts', step: 'tls' },
  ]
  mockState.healSecurityLayer = async findings => {
    healedFindings.push([...findings])
    return ['url', 'tls']
  }

  await prepare.healSecurityLayerNow()
  assert.equal(healedFindings.length, 1)
  assert.equal(healedFindings[0]!.length, 2)
  assert.deepEqual(mockState.logs, [
    { level: 'warn', message: 'self-heal: url handler missing' },
    { level: 'warn', message: 'self-heal: tls bundle missing' },
  ])

  mockState.logs.length = 0
  mockState.resolveSelfHealFindings = () => {
    throw new Error('probe crashed')
  }
  await prepare.healSecurityLayerNow()
  assert.deepEqual(mockState.logs, [
    { level: 'warn', message: 'self-heal: skipped — probe crashed' },
  ])
})

test('main runs full local flow, recovers managed pnpm, and handles failures and CI mode', async t => {
  const { bundlePath, homeDir } = makeTempRepo(t)

  // 1. Non-recoverable activateManagedPnpm error rethrows
  mockState.activateManagedPnpm = () => {
    throw new Error('fatal pnpm config error')
  }
  await assert.rejects(() => prepare.main(), /fatal pnpm config error/)

  // 2. Recoverable ERR_MANAGED_PNPM_SETUP_REQUIRED installs pnpm, refreshes shim, and completes full local flow
  let activateCount = 0
  const steps: string[] = []
  mockState.isCI = () => false
  mockState.activateManagedPnpm = () => {
    activateCount += 1
    if (activateCount === 1) {
      throw Object.assign(new Error('needs setup'), {
        code: 'ERR_MANAGED_PNPM_SETUP_REQUIRED',
      })
    }
    steps.push('activate')
    return undefined
  }
  mockState.installPnpm = () => {
    steps.push('installPnpm')
    return '/tmp/bin/pnpm'
  }
  mockState.refreshPnpmShim = bin => steps.push(`refreshShim:${bin}`)
  mockState.bakePricingModule = () => steps.push('pricing')
  mockState.bakePackVersion = () => steps.push('packVersion')
  mockState.probePackFreshness = () => steps.push('freshness')
  mockState.getEnvValue = key =>
    key === 'CODEX_HOME' ? path.join(homeDir, 'custom-codex') : undefined
  mockState.healCodexPluginHooks = codexHome => {
    steps.push(`codexHeal:${codexHome}`)
    return 2
  }
  mockState.spawn = async (_cmd, args) => {
    steps.push(`spawn:${args[0]}`)
  }
  mockState.serviceIsInstalled = () => false
  mockState.resolveSelfHealFindings = () => []
  mockState.healSecurityLayer = async () => {
    steps.push('selfHeal')
    return []
  }

  await withPlatform('linux', () => prepare.main())
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(steps, [
    'installPnpm',
    'refreshShim:/tmp/bin/pnpm',
    'activate',
    'pricing',
    'packVersion',
    'freshness',
    `codexHeal:${path.join(homeDir, 'custom-codex')}`,
    'spawn:.vowen/scripts/build/oxlint-bundle.mts',
    'spawn:.vowen/scripts/install/git-hooks.mts',
    'spawn:.vowen/scripts/ai/balancer/service/index.mts',
    'selfHeal',
  ])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message === 'prepare: repaired 2 Codex plugin hook file(s).',
    ),
  )

  // 3. Existing oxlint bundle + codex hook error + install-git-hooks failure sets exitCode = 1
  mockState.logs.length = 0
  mkdirSync(path.dirname(bundlePath), { recursive: true })
  writeFileSync(bundlePath, 'bundled')
  mockState.activateManagedPnpm = () => undefined
  mockState.getEnvValue = () => undefined
  mockState.healCodexPluginHooks = () => {
    throw new Error('codex unreadable')
  }
  mockState.spawn = async (_cmd, args) => {
    if (args[0] === '.vowen/scripts/install/git-hooks.mts') {
      throw new Error('git-hooks failed')
    }
  }
  await prepare.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message === 'prepare: Codex plugin hooks skipped — codex unreadable',
    ),
  )

  // 4. reconcileHookDispatch failure sets exitCode = 1
  process.exitCode = undefined
  mockState.logs.length = 0
  mockState.healCodexPluginHooks = () => 0
  mockState.spawn = async () => undefined
  mockState.hasVowenHookSource = () => true
  mockState.dispatchTableIsCurrent = () => false
  mockState.spawnWithRetry = async () => {
    throw new Error('hook-bundle failed')
  }
  await prepare.main()
  assert.equal(process.exitCode, 1)

  // 5. CI mode skips self-heal and returns early
  process.exitCode = undefined
  mockState.isCI = () => true
  mockState.dispatchTableIsCurrent = () => true
  let selfHealRan = false
  mockState.resolveSelfHealFindings = () => {
    selfHealRan = true
    return []
  }
  await prepare.main()
  assert.equal(process.exitCode, undefined)
  assert.equal(selfHealRan, false)
})

test('CLI entrypoint responds to --describe --json under isMainModule without side effects', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'prepare-cli-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const res = spawnSync(
    process.execPath,
    [PREPARE_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const manifest = JSON.parse(res.stdout) as { name: string }
  assert.equal(manifest.name, 'prepare.mts')
})
