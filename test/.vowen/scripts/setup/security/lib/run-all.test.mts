import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface RunAllMockState {
  calls: string[]
  logs: Array<{ level: string; message: string }>
  outcomes: Record<string, boolean>
}

const MOCK_KEY = Symbol.for('vowen.test.runAllMocks')
const mockState: RunAllMockState = {
  calls: [],
  logs: [],
  outcomes: {
    setupAgentShield: true,
    setupFnox: true,
    setupJactionlint: true,
    setupOpengrep: true,
    setupSkillSpector: true,
    setupTrivy: true,
    setupTrufflehog: true,
    setupUv: true,
    setupZizmor: true,
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:run-all-installers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.runAllMocks')]
          const makeInstaller = name => async () => {
            state.calls.push(name)
            return state.outcomes[name] ?? false
          }
          export const setupAgentShield = makeInstaller('setupAgentShield')
          export const setupFnox = makeInstaller('setupFnox')
          export const setupJactionlint = makeInstaller('setupJactionlint')
          export const setupOpengrep = makeInstaller('setupOpengrep')
          export const setupSkillSpector = makeInstaller('setupSkillSpector')
          export const setupTrivy = makeInstaller('setupTrivy')
          export const setupTrufflehog = makeInstaller('setupTrufflehog')
          export const setupUv = makeInstaller('setupUv')
          export const setupZizmor = makeInstaller('setupZizmor')
        `,
      }
    }
    if (url === 'mock:run-all-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.runAllMocks')]
          export function getScriptLogger() {
            return {
              error: message => state.logs.push({ level: 'error', message: String(message) }),
              fail: message => state.logs.push({ level: 'fail', message: String(message) }),
              info: message => state.logs.push({ level: 'info', message: String(message) }),
              log: message => state.logs.push({ level: 'log', message: String(message) }),
              warn: message => state.logs.push({ level: 'warn', message: String(message) }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/run-all.mts',
      )
    ) {
      if (specifier === './installers.mts') {
        return { shortCircuit: true, url: 'mock:run-all-installers' }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:run-all-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runSetupAll } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/run-all.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetState(overrides: Record<string, boolean> = {}): void {
  mockState.calls.length = 0
  mockState.logs.length = 0
  mockState.outcomes = {
    setupAgentShield: true,
    setupFnox: true,
    setupJactionlint: true,
    setupOpengrep: true,
    setupSkillSpector: true,
    setupTrivy: true,
    setupTrufflehog: true,
    setupUv: true,
    setupZizmor: true,
    ...overrides,
  }
}

test('runSetupAll reports all tools ready when every installer succeeds', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetState()
  await runSetupAll()

  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.calls.length, 9)
  // AgentShield, Zizmor, fnox, uv run sequentially before the parallel batch.
  assert.deepEqual(mockState.calls.slice(0, 4), [
    'setupAgentShield',
    'setupZizmor',
    'setupFnox',
    'setupUv',
  ])

  const logMessages = mockState.logs
    .filter(entry => entry.level === 'log')
    .map(entry => entry.message)
  assert.ok(logMessages.includes('=== Summary ==='))
  assert.ok(logMessages.includes('jactionlint:   ready'))
  assert.ok(logMessages.includes('AgentShield:   ready'))
  assert.ok(logMessages.includes('All security tools ready.'))
})

test('runSetupAll sets exitCode = 1 and logs not-ready statuses on failures', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetState({
    setupAgentShield: false,
    setupTrivy: false,
  })
  await runSetupAll()

  assert.equal(process.exitCode, 1)

  const logMessages = mockState.logs
    .filter(entry => entry.level === 'log')
    .map(entry => entry.message)
  assert.ok(logMessages.includes('AgentShield:   NOT AVAILABLE'))
  assert.ok(logMessages.includes('Trivy:         FAILED'))
  assert.ok(logMessages.includes('Zizmor:        ready'))

  const warnMessages = mockState.logs
    .filter(entry => entry.level === 'warn')
    .map(entry => entry.message)
  assert.ok(warnMessages.includes('Some tools not available. See above.'))

  const errorMessages = mockState.logs
    .filter(entry => entry.level === 'error')
    .map(entry => entry.message)
  assert.ok(errorMessages.includes(''))
})
