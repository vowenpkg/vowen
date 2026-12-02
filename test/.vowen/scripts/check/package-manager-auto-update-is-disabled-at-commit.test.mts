import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { AutoUpdateStatus } from '../../../../packages/ai/catalog/hooks/vowen/_shared/package/manager-auto-update.mts'

interface AutoUpdateMockState {
  logs: {
    error: string[]
    fail: string[]
    info: string[]
    log: string[]
    warn: string[]
  }
  results: AutoUpdateStatus[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.package-manager-auto-update-is-disabled-at-commit.test.mocks',
)
const ROOT_DIR = path.resolve(import.meta.dirname, '../../../..')
const TARGET_URL = pathToFileURL(
  path.join(
    ROOT_DIR,
    '.vowen/scripts/check/package-manager-auto-update-is-disabled-at-commit.mts',
  ),
).href

const mockState: AutoUpdateMockState = {
  logs: {
    error: [],
    fail: [],
    info: [],
    log: [],
    warn: [],
  },
  results: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pmau-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.package-manager-auto-update-is-disabled-at-commit.test.mocks')]
          export function auditCurrentPlatform() {
            return state.results
          }
        `,
      }
    }
    if (url === 'mock:pmau-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.package-manager-auto-update-is-disabled-at-commit.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.logs.error.push(msg),
              fail: msg => state.logs.fail.push(msg),
              info: msg => state.logs.info.push(msg),
              log: msg => state.logs.log.push(msg),
              warn: msg => state.logs.warn.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:pmau-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pmau-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.package-manager-auto-update-is-disabled-at-commit.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/package/manager-auto-update.mts'
      ) {
        return { shortCircuit: true, url: 'mock:pmau-shared' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pmau-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pmau-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pmau-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/package-manager-auto-update-is-disabled-at-commit.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  mockState.logs.error.length = 0
  mockState.logs.fail.length = 0
  mockState.logs.info.length = 0
  mockState.logs.log.length = 0
  mockState.logs.warn.length = 0
  mockState.results = []
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('package-manager-auto-update-is-disabled-at-commit', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    mockState.results = []
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
  })

  it('logs disabled and absent managers and exits 0 when none are enabled', () => {
    mockState.results = [
      {
        id: 'npm',
        state: 'disabled',
        reason: 'update-notifier=false',
        fix: 'npm config set update-notifier false',
      },
      {
        id: 'homebrew',
        state: 'absent',
        reason: 'brew not found',
        fix: 'export HOMEBREW_NO_AUTO_UPDATE=1',
      },
    ]

    main()

    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs.log, [
      '  ok  npm: update-notifier=false',
      '  --  homebrew: brew not found (not applicable)',
      'package-manager auto-update: disabled on every installed manager.',
    ])
    assert.deepEqual(mockState.logs.error, [])
    assert.deepEqual(mockState.logs.fail, [])
  })

  it('reports enabled managers with fixes and sets exitCode 1', () => {
    mockState.results = [
      {
        id: 'pnpm',
        state: 'disabled',
        reason: 'manage-package-manager-versions=false',
        fix: 'pnpm config set manage-package-manager-versions false',
      },
      {
        id: 'homebrew',
        state: 'enabled',
        reason: 'HOMEBREW_NO_AUTO_UPDATE unset',
        fix: 'export HOMEBREW_NO_AUTO_UPDATE=1',
      },
      {
        id: 'npm',
        state: 'enabled',
        reason: 'update-notifier not disabled',
        fix: 'npm config set update-notifier false',
      },
    ]

    main()

    assert.equal(process.exitCode, 1)
    assert.deepEqual(mockState.logs.log, [
      '  ok  pnpm: manage-package-manager-versions=false',
    ])
    assert.deepEqual(mockState.logs.fail, [
      '  homebrew: HOMEBREW_NO_AUTO_UPDATE unset',
      '  npm: update-notifier not disabled',
    ])
    assert.deepEqual(mockState.logs.error, [
      '',
      '[package-manager-auto-update] 2 manager(s) still auto-update:',
      '    fix: export HOMEBREW_NO_AUTO_UPDATE=1',
      '    fix: npm config set update-notifier false',
      '',
      '  Or run the installer that sets every knob:',
      '    node .vowen/scripts/setup/security/tools.mts',
    ])
  })
})
