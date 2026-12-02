import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  HARDENED_GLOBAL_CONFIG,
  HARDENED_USER_SETTINGS,
} from '../../../../../.vowen/scripts/setup/claude/run.mts'

interface ConfigHardenedMockState {
  debugs: Array<{ namespace: string; args: unknown[] }>
  errors: string[]
  globalConfigPath: string
  hardenedGlobalConfig: Readonly<Record<string, unknown>>
  hardenedUserSettings: Readonly<Record<string, unknown>>
  logs: string[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  userSettingsPath: string
}

const MOCK_KEY = Symbol.for('vowen.test.configIsHardenedMocks')
const mockState: ConfigHardenedMockState = {
  debugs: [],
  errors: [],
  globalConfigPath: '/tmp/nonexistent-claude.json',
  hardenedGlobalConfig: HARDENED_GLOBAL_CONFIG,
  hardenedUserSettings: HARDENED_USER_SETTINGS,
  logs: [],
  runMainCalls: [],
  userSettingsPath: '/tmp/nonexistent-settings.json',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cih-claude-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.configIsHardenedMocks')]
          export const HARDENED_GLOBAL_CONFIG = state.hardenedGlobalConfig
          export const HARDENED_USER_SETTINGS = state.hardenedUserSettings
          export function globalConfigPath() {
            return state.globalConfigPath
          }
          export function userSettingsPath() {
            return state.userSettingsPath
          }
        `,
      }
    }
    if (url === 'mock:cih-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.configIsHardenedMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push(message),
              error: message => state.errors.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:cih-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.configIsHardenedMocks')]
          export function debugNs(namespace, ...args) {
            state.debugs.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:cih-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:cih-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.configIsHardenedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/agent/config-is-hardened.mts',
      )
    ) {
      if (specifier === '../../setup/claude/run.mts') {
        return { shortCircuit: true, url: 'mock:cih-claude-run' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cih-script-output' }
      }
      if (specifier === '../debug.mts') {
        return { shortCircuit: true, url: 'mock:cih-debug' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cih-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cih-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { hardeningViolations, main, userSettingsViolations } =
  await import('../../../../../.vowen/scripts/check/agent/config-is-hardened.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(dir: string): void {
  mockState.debugs.length = 0
  mockState.errors.length = 0
  mockState.logs.length = 0
  mockState.globalConfigPath = path.join(dir, '.claude.json')
  mockState.userSettingsPath = path.join(dir, '.claude', 'settings.json')
}

function buildHardenedUserSettings(): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  for (const [dottedKey, expected] of Object.entries(HARDENED_USER_SETTINGS)) {
    const segments = dottedKey.split('.')
    let cursor = root
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!
      if (!cursor[seg] || typeof cursor[seg] !== 'object') {
        cursor[seg] = {}
      }
      cursor = cursor[seg] as Record<string, unknown>
    }
    cursor[segments[segments.length - 1]!] = expected
  }
  return root
}

test('hardeningViolations returns empty when global config matches hardened spec', () => {
  assert.deepEqual(hardeningViolations({ ...HARDENED_GLOBAL_CONFIG }), [])
})

test('hardeningViolations detects missing and drifted global keys', () => {
  const keys = Object.keys(HARDENED_GLOBAL_CONFIG)
  assert.ok(keys.length > 0)
  assert.deepEqual(
    hardeningViolations({}),
    keys.map(key => ({
      key,
      expected: HARDENED_GLOBAL_CONFIG[key],
      actual: undefined,
    })),
  )

  const drifted: Record<string, unknown> = {
    [keys[0]!]: 'unexpected-value',
  }
  assert.deepEqual(hardeningViolations(drifted), [
    {
      key: keys[0]!,
      expected: HARDENED_GLOBAL_CONFIG[keys[0]!],
      actual: 'unexpected-value',
    },
  ])
})

test('userSettingsViolations checks nested dotted keys and handles non-object intermediates', () => {
  assert.deepEqual(userSettingsViolations(buildHardenedUserSettings()), [])

  const keys = Object.keys(HARDENED_USER_SETTINGS)
  const emptyViolations = userSettingsViolations({})
  assert.equal(emptyViolations.length, keys.length)

  const nullIntermediate = userSettingsViolations({
    attribution: null,
    pluginConfigs: 'not-an-object',
  })
  assert.equal(nullIntermediate.length, keys.length)
  assert.equal(
    nullIntermediate.find(v => v.key === 'attribution.sessionUrl')?.actual,
    undefined,
  )
})

test('main skips absent files in normal mode and stays silent with --quiet', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cih-absent-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  try {
    process.exitCode = undefined
    process.argv = ['node', 'config-is-hardened.mts']
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [
      '~/.claude/settings.json absent — nothing to harden; check skipped.',
      '~/.claude.json absent — nothing to harden; check skipped.',
    ])
    assert.deepEqual(mockState.errors, [])

    resetState(dir)
    process.argv = ['node', 'config-is-hardened.mts', '--quiet']
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [])
    assert.deepEqual(mockState.errors, [])
  } finally {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  }
})

test('main succeeds when both user settings and global config are hardened', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cih-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  mkdirSync(path.dirname(mockState.userSettingsPath), { recursive: true })
  writeFileSync(
    mockState.userSettingsPath,
    JSON.stringify(buildHardenedUserSettings()),
  )
  writeFileSync(
    mockState.globalConfigPath,
    JSON.stringify(HARDENED_GLOBAL_CONFIG),
  )

  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  try {
    process.exitCode = undefined
    process.argv = ['node', 'config-is-hardened.mts']
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.errors, [])
    assert.equal(mockState.debugs.length, 2)
    assert.equal(mockState.debugs[0]!.namespace, 'vowen:check')
    assert.equal(mockState.debugs[1]!.namespace, 'vowen:check')

    resetState(dir)
    process.argv = ['node', 'config-is-hardened.mts', '--quiet']
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.debugs, [])
  } finally {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  }
})

test('main reports invalid JSON in user settings and global config', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cih-badjson-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  mkdirSync(path.dirname(mockState.userSettingsPath), { recursive: true })
  writeFileSync(mockState.userSettingsPath, '{bad json')
  writeFileSync(mockState.globalConfigPath, '{also bad')

  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  try {
    process.exitCode = undefined
    process.argv = ['node', 'config-is-hardened.mts']
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errors.length, 2)
    assert.match(
      mockState.errors[0]!,
      /~\/\.claude\/settings\.json is not valid JSON/,
    )
    assert.match(mockState.errors[1]!, /~\/\.claude\.json is not valid JSON/)
  } finally {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  }
})

test('main reports drifted user settings and global config and sets exitCode 1', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cih-drift-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  mkdirSync(path.dirname(mockState.userSettingsPath), { recursive: true })
  writeFileSync(mockState.userSettingsPath, JSON.stringify({ fastMode: true }))
  writeFileSync(
    mockState.globalConfigPath,
    JSON.stringify({ copyOnSelect: false }),
  )

  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  try {
    process.exitCode = undefined
    process.argv = ['node', 'config-is-hardened.mts']
    main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.errors.some(line =>
        line.includes('User Claude settings have drifted'),
      ),
    )
    assert.ok(
      mockState.errors.some(line => line.includes('attribution.sessionUrl')),
    )
    assert.ok(
      mockState.errors.some(line =>
        line.includes('Global Claude config has drifted'),
      ),
    )
    assert.ok(mockState.errors.some(line => line.includes('copyOnSelect')))
  } finally {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  }
})

test('entrypoint registers runMain with SCRIPT_META and invokes main()', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cih-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /hardening/)

  resetState(dir)
  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  try {
    process.exitCode = undefined
    process.argv = ['node', 'config-is-hardened.mts', '--quiet']
    entry.fn()
    assert.equal(process.exitCode, undefined)
  } finally {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  }
})

test('CLI entrypoint executes in isolated child process via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cih-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const script = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/check/agent/config-is-hardened.mts',
      import.meta.url,
    ),
  )
  const runMock = path.join(dir, 'claude-run-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')
  const globalCfg = path.join(dir, '.claude.json')
  const userCfg = path.join(dir, '.claude', 'settings.json')
  mkdirSync(path.dirname(userCfg), { recursive: true })
  writeFileSync(userCfg, JSON.stringify(buildHardenedUserSettings()))
  writeFileSync(globalCfg, JSON.stringify(HARDENED_GLOBAL_CONFIG))

  writeFileSync(
    runMock,
    `export const HARDENED_GLOBAL_CONFIG = ${JSON.stringify(HARDENED_GLOBAL_CONFIG)}
export const HARDENED_USER_SETTINGS = ${JSON.stringify(HARDENED_USER_SETTINGS)}
export function globalConfigPath() { return ${JSON.stringify(globalCfg)} }
export function userSettingsPath() { return ${JSON.stringify(userCfg)} }
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/check/agent/config-is-hardened.mts') &&
      specifier === '../../setup/claude/run.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(runMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(process.execPath, ['--import', preload, script], {
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr)
})
