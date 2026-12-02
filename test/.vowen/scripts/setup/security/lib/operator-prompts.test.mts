import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import os from 'node:os'
import { after, describe, it, mock } from 'node:test'

import type { SparkleStatus } from '../../../../../../packages/ai/catalog/hooks/vowen/_shared/sparkle-auto-update.mts'

interface SparkleMockState {
  apps: Array<{ id: string; name: string; domain: string }>
  detectCalls: string[]
  detectMap: Record<string, SparkleStatus>
  disableCalls: string[]
  disableResult: Record<string, boolean>
}

const MOCK_KEY = Symbol.for('vowen.test.operatorPromptsMocks')
const mockState: SparkleMockState = {
  apps: [],
  detectCalls: [],
  detectMap: {},
  disableCalls: [],
  disableResult: {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:operator-prompts-sparkle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.operatorPromptsMocks')]
          export const SPARKLE_APPS = new Proxy([], {
            get(_target, prop) {
              return Reflect.get(state.apps, prop)
            },
          })
          export function detectSparkle(app) {
            state.detectCalls.push(app.id)
            return state.detectMap[app.id]
          }
          export function disableSparkle(app) {
            state.disableCalls.push(app.id)
            return state.disableResult[app.id] ?? true
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/operator-prompts.mts',
      ) &&
      specifier.endsWith('/sparkle-auto-update.mts')
    ) {
      return { shortCircuit: true, url: 'mock:operator-prompts-sparkle' }
    }
    return nextResolve(specifier, context)
  },
})

const { disableSparkleAutoUpdate } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/operator-prompts.mts')

describe('operator-prompts.mts', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  it('returns early on non-darwin platforms without inspecting Sparkle apps', t => {
    mock.method(os, 'platform', () => 'linux')
    t.after(() => mock.restoreAll())

    mockState.apps = [{ domain: 'dev.example.App', id: 'app', name: 'Example' }]
    mockState.detectCalls = []
    mockState.disableCalls = []

    const warnings: unknown[][] = []
    disableSparkleAutoUpdate({
      warn(...args) {
        warnings.push(args)
      },
    })

    assert.deepEqual(mockState.detectCalls, [])
    assert.deepEqual(mockState.disableCalls, [])
    assert.deepEqual(warnings, [])
  })

  it('skips absent/disabled apps, disables enabled apps, and warns when disable fails', t => {
    mock.method(os, 'platform', () => 'darwin')
    t.after(() => mock.restoreAll())

    mockState.apps = [
      { domain: 'dev.example.Absent', id: 'absent', name: 'AbsentApp' },
      { domain: 'dev.example.Disabled', id: 'disabled', name: 'DisabledApp' },
      { domain: 'dev.example.Ok', id: 'ok', name: 'OkApp' },
      { domain: 'dev.example.Fail', id: 'fail', name: 'FailApp' },
    ]
    mockState.detectCalls = []
    mockState.disableCalls = []
    mockState.detectMap = {
      absent: {
        domain: 'dev.example.Absent',
        enabledKeys: [],
        id: 'absent',
        name: 'AbsentApp',
        reason: 'absent',
        state: 'absent',
      },
      disabled: {
        domain: 'dev.example.Disabled',
        enabledKeys: [],
        id: 'disabled',
        name: 'DisabledApp',
        reason: 'disabled',
        state: 'disabled',
      },
      fail: {
        domain: 'dev.example.Fail',
        enabledKeys: ['SUEnableAutomaticChecks'],
        id: 'fail',
        name: 'FailApp',
        reason: 'enabled',
        state: 'enabled',
      },
      ok: {
        domain: 'dev.example.Ok',
        enabledKeys: ['SUEnableAutomaticChecks'],
        id: 'ok',
        name: 'OkApp',
        reason: 'enabled',
        state: 'enabled',
      },
    }
    mockState.disableResult = {
      fail: false,
      ok: true,
    }

    const warnings: unknown[][] = []
    disableSparkleAutoUpdate({
      warn(...args) {
        warnings.push(args)
      },
    })

    assert.deepEqual(mockState.detectCalls, [
      'absent',
      'disabled',
      'ok',
      'fail',
    ])
    assert.deepEqual(mockState.disableCalls, ['ok', 'fail'])
    assert.equal(warnings.length, 1)
    assert.match(
      String(warnings[0]?.[0]),
      /Failed to disable FailApp Sparkle auto-update.*defaults write dev\.example\.Fail SUEnableAutomaticChecks -bool false/u,
    )
  })
})
