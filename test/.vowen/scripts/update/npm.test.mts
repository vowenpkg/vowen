import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnResult {
  code: number | null
  exitCode: number | null
  signal: NodeJS.Signals | null
  stderr: string
  stdout: string
}

interface NpmMockState {
  installNpmCalls: number
  isWin32: boolean
  jqHandler: (...keys: string[]) => string | undefined
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<SpawnResult>
}

const MOCK_KEY = Symbol.for('vowen.test.updateNpmMocks')

const mockState: NpmMockState = {
  installNpmCalls: 0,
  isWin32: false,
  jqHandler: () => undefined,
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stderr: '',
    stdout: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:update-npm-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateNpmMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:update-npm-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateNpmMocks')]
          export function isWin32() {
            return state.isWin32
          }
        `,
      }
    }
    if (url === 'mock:update-npm-install') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateNpmMocks')]
          export function installNpm() {
            state.installNpmCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:update-npm-bootstrap') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateNpmMocks')]
          export function jq(...keys) {
            return state.jqHandler(...keys)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/npm.mts')) {
      if (specifier === './process.mts') {
        return { shortCircuit: true, url: 'mock:update-npm-process' }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:update-npm-platform' }
      }
      if (specifier === '../setup/lib/install-npm.mjs') {
        return { shortCircuit: true, url: 'mock:update-npm-install' }
      }
      if (specifier === '../setup/lib/bootstrap-common.mjs') {
        return { shortCircuit: true, url: 'mock:update-npm-bootstrap' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { reconcileNpm, verifyActiveNpmVersion } =
  await import('../../../../.vowen/scripts/update/npm.mts')

function resetMocks(): void {
  mockState.installNpmCalls = 0
  mockState.isWin32 = false
  mockState.jqHandler = () => '10.9.2'
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stderr: '',
    stdout: '10.9.2\n',
  })
}

test.after(() => {
  hooks.deregister()
})

test('verifyActiveNpmVersion passes when actual matches expected', () => {
  assert.doesNotThrow(() => verifyActiveNpmVersion('10.9.2', '10.9.2'))
})

test('verifyActiveNpmVersion throws with actual or fallback message on mismatch', () => {
  assert.throws(() => verifyActiveNpmVersion('10.9.2', '10.9.1'), {
    message: /Saw 10\.9\.1; wanted 10\.9\.2/,
  })
  assert.throws(() => verifyActiveNpmVersion('10.9.2', undefined), {
    message: /Saw no npm version; wanted 10\.9\.2/,
  })
})

test('reconcileNpm throws when external-tools.json has no npm version pin', async () => {
  resetMocks()
  mockState.jqHandler = () => undefined

  await assert.rejects(() => reconcileNpm(), {
    message: 'No npm version pin exists in external-tools.json.',
  })
  assert.equal(mockState.installNpmCalls, 0)
  assert.equal(mockState.spawnCalls.length, 0)
})

test('reconcileNpm throws when npm --version exits non-zero', async () => {
  resetMocks()
  mockState.isWin32 = true
  mockState.spawnHandler = async () => ({
    code: 127,
    exitCode: 127,
    signal: null,
    stderr: 'not found',
    stdout: '',
  })

  await assert.rejects(() => reconcileNpm(), {
    message: 'Active npm version check failed with exit 127.',
  })
  assert.equal(mockState.installNpmCalls, 1)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, 'npm')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['--version'])
  assert.equal(mockState.spawnCalls[0]?.options['shell'], true)
})

test('reconcileNpm throws when active npm version mismatches pinned version', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stderr: '',
    stdout: '10.8.0\n',
  })

  await assert.rejects(() => reconcileNpm(), {
    message: /Active npm version mismatch\..*Saw 10\.8\.0; wanted 10\.9\.2/,
  })
})

test('reconcileNpm succeeds when installed npm matches pinned version', async () => {
  resetMocks()

  await assert.doesNotReject(() => reconcileNpm())
  assert.equal(mockState.installNpmCalls, 1)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]?.options, {
    shell: false,
    stdio: 'pipe',
    stdioString: true,
    throws: false,
  })
})
