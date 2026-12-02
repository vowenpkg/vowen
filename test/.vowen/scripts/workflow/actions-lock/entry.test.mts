import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { ActionsLockMode } from '../../../../../.vowen/scripts/workflow/actions-lock/actions-lock.mts'

interface EntryMockState {
  commandCalls: ActionsLockMode[]
  commandResult: { data: unknown | undefined; exitCode: number }
  teardownCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.actionsLockEntryMocks')
const mockState: EntryMockState = {
  commandCalls: [],
  commandResult: { data: { ok: true }, exitCode: 0 },
  teardownCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:entry-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockEntryMocks')]
          export function installChildTeardown() {
            state.teardownCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:entry-actions-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockEntryMocks')]
          export async function runActionsLockCommand(mode) {
            state.commandCalls.push(mode)
            return state.commandResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/workflow/actions-lock/entry.mts',
      )
    ) {
      if (specifier === '../../process/lifecycle.mts') {
        return { shortCircuit: true, url: 'mock:entry-lifecycle' }
      }
      if (specifier === './actions-lock.mts') {
        return { shortCircuit: true, url: 'mock:entry-actions-lock' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runActionsLockMain } =
  await import('../../../../../.vowen/scripts/workflow/actions-lock/entry.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('runActionsLockMain installs child teardown and delegates to runActionsLockCommand', async () => {
  mockState.commandCalls.length = 0
  mockState.teardownCalls = 0
  mockState.commandResult = { data: { installed: true }, exitCode: 0 }

  const installResult = await runActionsLockMain('install')
  assert.deepEqual(installResult, { data: { installed: true }, exitCode: 0 })

  mockState.commandResult = { data: undefined, exitCode: 2 }
  const generateResult = await runActionsLockMain('generate')
  assert.deepEqual(generateResult, { data: undefined, exitCode: 2 })

  const doctorResult = await runActionsLockMain('doctor')
  assert.deepEqual(doctorResult, { data: undefined, exitCode: 2 })

  assert.equal(mockState.teardownCalls, 3)
  assert.deepEqual(mockState.commandCalls, ['install', 'generate', 'doctor'])
})
