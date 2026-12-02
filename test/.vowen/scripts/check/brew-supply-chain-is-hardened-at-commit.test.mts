import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import type { BrewSecurityStatus } from '../../../../packages/ai/catalog/hooks/vowen/_shared/brew-supply-chain.mts'

interface LogEntry {
  readonly level: 'error' | 'log'
  readonly message: string
}

interface BrewSupplyChainMockState {
  logs: LogEntry[]
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  status: BrewSecurityStatus
}

const MOCK_KEY = Symbol.for('vowen.test.brewSupplyChainMocks')
const mockState: BrewSupplyChainMockState = {
  logs: [],
  runMainCalls: [],
  status: {
    missingEnv: [],
    reason: 'brew not on PATH',
    state: 'absent',
    version: undefined,
    versionOk: false,
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:brew-supply-chain-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:brew-supply-chain-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewSupplyChainMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:brew-supply-chain-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewSupplyChainMocks')]
          const logger = {
            log(message) { state.logs.push({ level: 'log', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:brew-supply-chain-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewSupplyChainMocks')]
          export const BREW_MIN_VERSION = '7.0.0'
          export function detectBrewSecurity() {
            return state.status
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/brew-supply-chain-is-hardened-at-commit.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:brew-supply-chain-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:brew-supply-chain-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:brew-supply-chain-logger' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/brew-supply-chain.mts'
      ) {
        return { shortCircuit: true, url: 'mock:brew-supply-chain-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/brew-supply-chain-is-hardened-at-commit.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('entrypoint guard registers main with SCRIPT_META and invokes main', () => {
  const prevExitCode = process.exitCode
  try {
    mockState.logs = []
    mockState.status = {
      missingEnv: [],
      reason: 'brew not on PATH',
      state: 'absent',
      version: undefined,
      versionOk: false,
    }
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.describe, /Homebrew supply-chain hardening/)
    assert.match(entry.meta.help, /brew-supply-chain-is-hardened-at-commit/)
    entry.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logs.length, 1)
  } finally {
    process.exitCode = prevExitCode
  }
})

test('main passes with exitCode 0 when brew is absent or hardened', () => {
  const prevExitCode = process.exitCode
  try {
    mockState.logs = []
    mockState.status = {
      missingEnv: [],
      reason: 'brew not on PATH',
      state: 'absent',
      version: undefined,
      versionOk: false,
    }
    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message: '  --  homebrew: brew not on PATH (not applicable)',
      },
    ])

    mockState.logs = []
    mockState.status = {
      missingEnv: [],
      reason: 'Homebrew 7.0.0 with tap-trust + cask-SHA enforced',
      state: 'hardened',
      version: '7.0.0',
      versionOk: true,
    }
    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message:
          '  ok  homebrew: Homebrew 7.0.0 with tap-trust + cask-SHA enforced',
      },
    ])
  } finally {
    process.exitCode = prevExitCode
  }
})

test('main fails with exitCode 1 and prints version and env remediation when unhardened', () => {
  const prevExitCode = process.exitCode
  try {
    mockState.logs = []
    mockState.status = {
      missingEnv: [
        {
          name: 'HOMEBREW_CASK_OPTS',
          protects: 'refuses unverified casks',
          value: '--require-sha',
        },
      ],
      reason:
        'Homebrew 6.0.0 is below the 7.0.0 floor; unset: HOMEBREW_CASK_OPTS',
      state: 'unhardened',
      version: '6.0.0',
      versionOk: false,
    }
    main()
    assert.equal(process.exitCode, 1)
    const messages = mockState.logs.map(entry => entry.message)
    assert.ok(messages.some(m => m.includes('Homebrew is not hardened')))
    assert.ok(messages.some(m => m.includes('brew update && brew upgrade')))
    assert.ok(messages.some(m => m.includes('HOMEBREW_CASK_OPTS')))
    assert.ok(messages.some(m => m.includes('setup/security/tools.mts')))

    mockState.logs = []
    mockState.status = {
      missingEnv: [],
      reason: 'Homebrew 6.0.0 is below the 7.0.0 floor',
      state: 'unhardened',
      version: '6.0.0',
      versionOk: false,
    }
    main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.every(entry => !entry.message.includes('include ')),
    )

    mockState.logs = []
    mockState.status = {
      missingEnv: [
        {
          name: 'HOMEBREW_REQUIRE_TAP_TRUST',
          protects: 'refuses untrusted taps',
          value: '1',
        },
      ],
      reason: 'unset: HOMEBREW_REQUIRE_TAP_TRUST',
      state: 'unhardened',
      version: '7.0.0',
      versionOk: true,
    }
    main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.every(
        entry => !entry.message.includes('brew update && brew upgrade'),
      ),
    )
    assert.ok(
      mockState.logs.some(entry =>
        entry.message.includes('HOMEBREW_REQUIRE_TAP_TRUST'),
      ),
    )
  } finally {
    process.exitCode = prevExitCode
  }
})
