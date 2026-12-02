import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/ai/balancer/auth.mts',
    import.meta.url,
  ),
)

const BALANCER_HELPER =
  'node /repo/scripts/vowen/ai/balancer/anthropic-key-command.mts'
const BALANCER_URL = 'http://127.0.0.1:7778'

interface AuthMockState {
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  settingsPath: string
}

const defaultTmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-default-'))
const MOCK_KEY = Symbol.for('vowen.test.authMocks')
const mockState: AuthMockState = {
  runMainCalls: [],
  settingsPath: path.join(defaultTmp, '.claude', 'settings.json'),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-claude-model') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authMocks')]
          export function claudeSettingsPath() {
            return state.settingsPath
          }
        `,
      }
    }
    if (url === 'mock:auth-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:auth-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/ai/balancer/auth.mts')) {
      if (specifier === '../claude-model.mts') {
        return { shortCircuit: true, url: 'mock:auth-claude-model' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:auth-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:auth-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  rmSync(defaultTmp, { recursive: true, force: true })
})

const {
  AI_BALANCER_ENABLED_KEY,
  AI_BALANCER_ENABLED_OFF,
  AI_BALANCER_ENABLED_ON,
  AUTH_ROUTE_BALANCER,
  AUTH_ROUTE_CONNECTORS,
  BALANCER_ENV_KEYS,
  backupPath,
  currentAuth,
  extractBalancerConfig,
  isManagedAliasKey,
  main,
  mergeBalancerConfig,
  readSettings,
  reportStatus,
  stripBalancerFromSettings,
  switchToBalancer,
  switchToConnectors,
  withBalancerDisabled,
  withBalancerEnabled,
  writeBackup,
  writeSettings,
} = await import('../../../../../.vowen/scripts/ai/balancer/auth.mts')

test('isManagedAliasKey matches tier aliases and rejects unrelated keys', () => {
  assert.equal(isManagedAliasKey('ANTHROPIC_DEFAULT_OPUS_MODEL'), true)
  assert.equal(isManagedAliasKey('ANTHROPIC_DEFAULT_SONNET_MODEL_NAME'), true)
  assert.equal(
    isManagedAliasKey('ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION'),
    true,
  )
  assert.equal(isManagedAliasKey('CLAUDE_CODE_SUBAGENT_MODEL'), true)

  assert.equal(isManagedAliasKey('ANTHROPIC_BASE_URL'), false)
  assert.equal(isManagedAliasKey('CLAUDE_CODE_SUBAGENT_MODEL_NAME'), false)
  assert.equal(isManagedAliasKey('ANTHROPIC_DEFAULT_OPUS_MODEL_EXTRA'), false)
})

test('currentAuth resolves explicit flag, apiKeyHelper, base URL, and fallback', () => {
  assert.equal(
    currentAuth({ env: { [AI_BALANCER_ENABLED_KEY]: '1' } }),
    AUTH_ROUTE_BALANCER,
  )
  assert.equal(
    currentAuth({
      apiKeyHelper: BALANCER_HELPER,
      env: {
        [AI_BALANCER_ENABLED_KEY]: '0',
        ANTHROPIC_BASE_URL: BALANCER_URL,
      },
    }),
    AUTH_ROUTE_CONNECTORS,
  )
  assert.equal(
    currentAuth({ apiKeyHelper: BALANCER_HELPER }),
    AUTH_ROUTE_BALANCER,
  )
  assert.equal(
    currentAuth({ env: { ANTHROPIC_BASE_URL: BALANCER_URL } }),
    AUTH_ROUTE_BALANCER,
  )
  assert.equal(currentAuth({ env: null }), AUTH_ROUTE_CONNECTORS)
  assert.equal(currentAuth({ env: ['not-an-object'] }), AUTH_ROUTE_CONNECTORS)
  assert.equal(currentAuth({}), AUTH_ROUTE_CONNECTORS)
})

test('stripBalancerFromSettings removes balancer keys and preserves user keys', () => {
  const { next, removed } = stripBalancerFromSettings({
    apiKeyHelper: BALANCER_HELPER,
    env: {
      AI_BALANCER_PRIMARY_PROVIDER: 'fireworks',
      ANTHROPIC_BASE_URL: BALANCER_URL,
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-fast-latest[1m]',
      ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION: 'desc',
      ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'name',
      USER_VAR: 'keep-me',
    },
    theme: 'dark',
  })

  assert.deepEqual(removed, [
    'apiKeyHelper',
    'env.AI_BALANCER_PRIMARY_PROVIDER',
    'env.ANTHROPIC_BASE_URL',
    'env.ANTHROPIC_DEFAULT_OPUS_MODEL',
    'env.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
    'env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
  ])
  assert.equal('apiKeyHelper' in next, false)
  assert.equal(next['theme'], 'dark')
  assert.deepEqual(next['env'], { USER_VAR: 'keep-me' })

  const customHelper = stripBalancerFromSettings({
    apiKeyHelper: '/usr/local/bin/custom-helper',
    env: null,
  })
  assert.deepEqual(customHelper.removed, [])
  assert.equal(
    customHelper.next['apiKeyHelper'],
    '/usr/local/bin/custom-helper',
  )
})

test('extractBalancerConfig and mergeBalancerConfig round-trip only balancer keys', () => {
  assert.deepEqual(extractBalancerConfig({ env: null }), {
    apiKeyHelper: undefined,
    env: { __proto__: null },
  })

  const config = extractBalancerConfig({
    apiKeyHelper: BALANCER_HELPER,
    env: {
      [BALANCER_ENV_KEYS[0]!]: BALANCER_URL,
      [BALANCER_ENV_KEYS[2]!]: 'fireworks',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-flash',
      OPERATOR_ONLY: 'ignore-me',
    },
    permissions: ['allow-read'],
  })

  assert.equal(config.apiKeyHelper, BALANCER_HELPER)
  assert.deepEqual(config.env, {
    __proto__: null,
    AI_BALANCER_PRIMARY_PROVIDER: 'fireworks',
    ANTHROPIC_BASE_URL: BALANCER_URL,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-flash',
  })

  const merged = mergeBalancerConfig(
    {
      env: { USER_FLAG: 'yes' },
      theme: 'light',
    },
    config,
  )
  assert.deepEqual(merged.added, [
    'apiKeyHelper',
    'env.ANTHROPIC_BASE_URL',
    'env.AI_BALANCER_PRIMARY_PROVIDER',
    'env.ANTHROPIC_DEFAULT_HAIKU_MODEL',
  ])
  assert.equal(merged.next['apiKeyHelper'], BALANCER_HELPER)
  assert.equal(merged.next['theme'], 'light')
  assert.deepEqual(merged.next['env'], {
    __proto__: null,
    AI_BALANCER_PRIMARY_PROVIDER: 'fireworks',
    ANTHROPIC_BASE_URL: BALANCER_URL,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-v4-flash',
    USER_FLAG: 'yes',
  })

  const emptyMerged = mergeBalancerConfig(
    { theme: 'solarized' },
    { apiKeyHelper: undefined, env: { __proto__: null } },
  )
  assert.deepEqual(emptyMerged.added, [])
  assert.equal('env' in emptyMerged.next, false)

  const arrayEnvMerged = mergeBalancerConfig(
    { env: ['bad'] },
    { apiKeyHelper: undefined, env: { __proto__: null } },
  )
  assert.deepEqual(arrayEnvMerged.next['env'], { __proto__: null })
})

test('withBalancerDisabled and withBalancerEnabled manage AI_BALANCER_ENABLED flag', () => {
  const disabledFromMissing = withBalancerDisabled({ theme: 'dark' })
  assert.deepEqual(disabledFromMissing['env'], {
    __proto__: null,
    [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_OFF,
  })

  const enabledFromExisting = withBalancerEnabled({
    env: { FOO: 'bar', [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_OFF },
  })
  assert.deepEqual(enabledFromExisting['env'], {
    __proto__: null,
    [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_ON,
    FOO: 'bar',
  })

  const enabledFromNull = withBalancerEnabled({ env: null })
  assert.deepEqual(enabledFromNull['env'], {
    __proto__: null,
    [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_ON,
  })
})

test('readSettings, writeSettings, and writeBackup handle valid, invalid, and missing files', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-io-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const settingsPath = path.join(tmp, 'settings.json')
  assert.equal(readSettings(settingsPath), undefined)
  assert.equal(writeBackup(settingsPath), false)

  writeFileSync(settingsPath, '["array-not-object"]')
  assert.equal(readSettings(settingsPath), undefined)

  writeFileSync(settingsPath, '{bad json')
  assert.equal(readSettings(settingsPath), undefined)

  writeSettings(settingsPath, { env: { A: '1' } })
  assert.deepEqual(readSettings(settingsPath), { env: { A: '1' } })
  assert.equal(readFileSync(settingsPath, 'utf8').endsWith('\n'), true)

  assert.equal(writeBackup(settingsPath), true)
  assert.equal(existsSync(backupPath(settingsPath)), true)
  assert.deepEqual(readSettings(backupPath(settingsPath)), { env: { A: '1' } })
})

test('switchToConnectors, switchToBalancer, and reportStatus transition routes and preserve user edits', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-switch-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const settingsPath = path.join(tmp, 'settings.json')

  // Missing settings file.
  const missingConn = switchToConnectors({ settingsPath })
  assert.equal(missingConn.changed, false)
  assert.equal(missingConn.route, AUTH_ROUTE_CONNECTORS)
  assert.match(missingConn.lines[0]!, /No readable/)

  const missingStatus = reportStatus({ settingsPath })
  assert.equal(missingStatus.changed, false)
  assert.equal(missingStatus.route, AUTH_ROUTE_CONNECTORS)
  assert.match(missingStatus.lines[0]!, /No readable/)

  // Start on balancer route and switch to connectors.
  writeSettings(settingsPath, {
    apiKeyHelper: BALANCER_HELPER,
    env: {
      ANTHROPIC_BASE_URL: BALANCER_URL,
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-fast-latest[1m]',
      ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'GLM',
      USER_CUSTOM: 'keep',
    },
    theme: 'dark',
  })
  assert.deepEqual(reportStatus({ settingsPath }), {
    changed: false,
    lines: ['On the balancer route: connectors are off while it is.'],
    route: AUTH_ROUTE_BALANCER,
  })

  const toConnectors = switchToConnectors({ settingsPath })
  assert.equal(toConnectors.changed, true)
  assert.equal(toConnectors.route, AUTH_ROUTE_CONNECTORS)
  assert.match(toConnectors.lines[0]!, /removed 4 balancer key/)
  assert.equal(existsSync(backupPath(settingsPath)), true)

  const afterConnectors = readSettings(settingsPath)!
  assert.equal('apiKeyHelper' in afterConnectors, false)
  assert.deepEqual(afterConnectors['env'], {
    [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_OFF,
    USER_CUSTOM: 'keep',
  })

  // Idempotent second switchToConnectors call.
  const alreadyConnectors = switchToConnectors({ settingsPath })
  assert.equal(alreadyConnectors.changed, false)
  assert.match(alreadyConnectors.lines[0]!, /Already on the claude\.ai login/)

  // Status on connectors with backup present.
  assert.deepEqual(reportStatus({ settingsPath }), {
    changed: false,
    lines: [
      'On the claude.ai login: connectors load on launch (backup present).',
    ],
    route: AUTH_ROUTE_CONNECTORS,
  })

  // Connectors flag with leftover balancer key still strips without overwriting backup.
  writeSettings(settingsPath, {
    env: {
      [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_OFF,
      ANTHROPIC_BASE_URL: BALANCER_URL,
      USER_EDIT: 'preserved',
    },
  })
  const cleanupConnectors = switchToConnectors({ settingsPath })
  assert.equal(cleanupConnectors.changed, true)
  assert.match(cleanupConnectors.lines[0]!, /removed 1 balancer key/)

  // Operator edits settings while on login, then switches back to balancer.
  writeSettings(settingsPath, {
    env: {
      [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_OFF,
      USER_EDIT: 'preserved',
    },
    permissions: ['new-perm'],
  })
  const restored = switchToBalancer({ settingsPath })
  assert.equal(restored.changed, true)
  assert.equal(restored.route, AUTH_ROUTE_BALANCER)
  assert.match(restored.lines[0]!, /Restored the balancer keys/)

  const afterRestore = readSettings(settingsPath)!
  assert.equal(afterRestore['apiKeyHelper'], BALANCER_HELPER)
  assert.deepEqual(afterRestore['permissions'], ['new-perm'])
  assert.deepEqual(afterRestore['env'], {
    [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_ON,
    ANTHROPIC_BASE_URL: BALANCER_URL,
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-fast-latest[1m]',
    ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'GLM',
    USER_EDIT: 'preserved',
  })

  // Status on balancer with backup present.
  assert.deepEqual(reportStatus({ settingsPath }), {
    changed: false,
    lines: [
      'On the balancer route: connectors are off while it is (backup present).',
    ],
    route: AUTH_ROUTE_BALANCER,
  })

  // Idempotent switchToBalancer when already on balancer.
  const alreadyBalancer = switchToBalancer({ settingsPath })
  assert.equal(alreadyBalancer.changed, false)
  assert.match(alreadyBalancer.lines[0]!, /Already on the balancer route/)
})

test('switchToBalancer works with missing settings or no usable backup', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-nobak-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const freshPath = path.join(tmp, 'fresh.json')
  const fromScratch = switchToBalancer({ settingsPath: freshPath })
  assert.equal(fromScratch.changed, true)
  assert.match(fromScratch.lines[0]!, /Enabled the balancer flag/)
  assert.deepEqual(readSettings(freshPath), {
    env: { [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_ON },
  })

  // Non-balancer backup is ignored when restoring.
  const nonBalPath = path.join(tmp, 'nonbal.json')
  writeSettings(nonBalPath, {
    env: { [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_OFF },
  })
  writeSettings(backupPath(nonBalPath), {
    env: { [AI_BALANCER_ENABLED_KEY]: AI_BALANCER_ENABLED_OFF },
  })
  const noUsableBak = switchToBalancer({ settingsPath: nonBalPath })
  assert.equal(noUsableBak.changed, true)
  assert.match(noUsableBak.lines[0]!, /Enabled the balancer flag/)
})

test('main dispatches connectors, balancer, status, and unknown commands using mocked default settingsPath', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-main-'))
  const savedSettingsPath = mockState.settingsPath
  const savedArgv = process.argv
  const claudeDir = path.join(tmp, '.claude')
  mkdirSync(claudeDir, { recursive: true })
  const tempSettings = path.join(claudeDir, 'settings.json')
  mockState.settingsPath = tempSettings

  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    },
  )
  const stderrMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    },
  )

  t.after(() => {
    mockState.settingsPath = savedSettingsPath
    process.argv = savedArgv
    stdoutMock.mock.restore()
    stderrMock.mock.restore()
    rmSync(tmp, { recursive: true, force: true })
  })

  // Top-level runMain registration captured on import.
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')

  writeSettings(tempSettings, {
    apiKeyHelper: BALANCER_HELPER,
    env: { ANTHROPIC_BASE_URL: BALANCER_URL },
  })

  process.argv = ['node', 'auth.mts']
  assert.equal(await main(), 0)
  assert.match(stdoutChunks.join(''), /On the balancer route/)

  stdoutChunks.length = 0
  process.argv = ['node', 'auth.mts', 'status']
  assert.equal(await main(), 0)
  assert.match(stdoutChunks.join(''), /On the balancer route/)

  stdoutChunks.length = 0
  process.argv = ['node', 'auth.mts', 'connectors']
  assert.equal(await main(), 0)
  assert.match(stdoutChunks.join(''), /Switched to the claude\.ai login/)

  stdoutChunks.length = 0
  process.argv = ['node', 'auth.mts', 'balancer']
  assert.equal(await main(), 0)
  assert.match(stdoutChunks.join(''), /Restored the balancer keys/)

  // Exercise the callback passed to runMain directly as well.
  stdoutChunks.length = 0
  process.argv = ['node', 'auth.mts', 'status']
  assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
  assert.match(stdoutChunks.join(''), /On the balancer route/)

  stderrChunks.length = 0
  process.argv = ['node', 'auth.mts', 'invalid-cmd']
  assert.equal(await main(), 1)
  assert.match(stderrChunks.join(''), /unknown command `invalid-cmd`/)
})

test('CLI entrypoint executes end-to-end with isolated HOME', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-cli-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const claudeDir = path.join(tmp, '.claude')
  mkdirSync(claudeDir, { recursive: true })
  const settingsPath = path.join(claudeDir, 'settings.json')
  writeSettings(settingsPath, {
    apiKeyHelper: BALANCER_HELPER,
    env: { ANTHROPIC_BASE_URL: BALANCER_URL },
  })

  const env = { ...process.env, HOME: tmp }

  const describeRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8', env },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as { description: string }
  assert.match(manifest.description, /balancer route/)

  const statusRes = spawnSync(process.execPath, [SCRIPT_PATH, 'status'], {
    encoding: 'utf8',
    env,
  })
  assert.equal(statusRes.status, 0, statusRes.stderr)
  assert.match(statusRes.stdout, /On the balancer route/)

  const badRes = spawnSync(process.execPath, [SCRIPT_PATH, 'bogus'], {
    encoding: 'utf8',
    env,
  })
  assert.equal(badRes.status, 1)
  assert.match(badRes.stderr, /unknown command `bogus`/)
})
