import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface SetupMockState {
  promptCalls: string[]
  promptReturn: number
  readCalls: string[]
  readReturn: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.authSetupMocks')
const BINDING_ID = 'a'.repeat(64)

const mockState: SetupMockState = {
  promptCalls: [],
  promptReturn: 0,
  readCalls: [],
  readReturn: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-setup-fnox-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authSetupMocks')]
          export function promptFnoxCredential(bindingId) {
            state.promptCalls.push(bindingId)
            return state.promptReturn
          }
          export function readFnoxCredential(bindingId) {
            state.readCalls.push(bindingId)
            return state.readReturn
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/auth/setup.mts') &&
      specifier === './fnox-store.mts'
    ) {
      return { shortCircuit: true, url: 'mock:auth-setup-fnox-store' }
    }
    return nextResolve(specifier, context)
  },
})

const { credentialImporter, verifyImportedCredential } =
  await import('../../../../.vowen/scripts/auth/setup.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.promptCalls.length = 0
  mockState.promptReturn = 0
  mockState.readCalls.length = 0
  mockState.readReturn = undefined
}

test('credentialImporter throws when terminal check returns false', () => {
  resetMocks()
  assert.throws(
    () =>
      credentialImporter({
        dependencies: {
          setup: () => 0,
          terminal: () => false,
        },
      }),
    {
      message: /Credential setup requires a foreground terminal/,
    },
  )
})

test('credentialImporter delegates to provided setup dependency when terminal is ready', async () => {
  resetMocks()
  const received: string[] = []
  const importer = credentialImporter({
    dependencies: {
      setup: async bindingId => {
        received.push(bindingId)
        return 7
      },
      terminal: () => true,
    },
  })

  const exitCode = await importer('ANTHROPIC_API_KEY', BINDING_ID)

  assert.equal(exitCode, 7)
  assert.deepEqual(received, [BINDING_ID])
})

test('credentialImporter uses default TTY and promptFnoxCredential dependencies', async t => {
  resetMocks()
  mockState.promptReturn = 0

  const stdinDescriptor = Object.getOwnPropertyDescriptor(
    process.stdin,
    'isTTY',
  )
  const stderrDescriptor = Object.getOwnPropertyDescriptor(
    process.stderr,
    'isTTY',
  )
  t.after(() => {
    if (stdinDescriptor) {
      Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
    if (stderrDescriptor) {
      Object.defineProperty(process.stderr, 'isTTY', stderrDescriptor)
    } else {
      delete (process.stderr as { isTTY?: boolean }).isTTY
    }
  })

  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })
  Object.defineProperty(process.stderr, 'isTTY', {
    configurable: true,
    value: true,
  })
  assert.throws(() => credentialImporter(), {
    message: /Credential setup requires a foreground terminal/,
  })

  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })
  const importer = credentialImporter()
  const code = await importer('ANTHROPIC_API_KEY', BINDING_ID)

  assert.equal(code, 0)
  assert.deepEqual(mockState.promptCalls, [BINDING_ID])
})

test('verifyImportedCredential returns 0 when secret exists and 1 when absent', async () => {
  resetMocks()
  mockState.readReturn = 'secret-value'
  assert.equal(
    await verifyImportedCredential('ANTHROPIC_API_KEY', BINDING_ID),
    0,
  )

  mockState.readReturn = undefined
  assert.equal(
    await verifyImportedCredential('ANTHROPIC_API_KEY', BINDING_ID),
    1,
  )
  assert.deepEqual(mockState.readCalls, [BINDING_ID, BINDING_ID])
})
