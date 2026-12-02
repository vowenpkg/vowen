import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnSyncCall {
  command: string
  args: string[]
  options: Record<string, unknown>
}

interface MockState {
  calls: SpawnSyncCall[]
  status: number | null
}

const MOCK_KEY = Symbol.for('vowen.test.laneEntrypointMocks')
const mockState: MockState = {
  calls: [],
  status: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ENTRYPOINT_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/test/lane-entrypoint.mts'),
).href
const EXPECTED_TEST_SCRIPT = fileURLToPath(
  new URL('../test.mts', ENTRYPOINT_URL),
)
const MOCK_CHILD_URL = 'mock:lane-entrypoint-child?test=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_CHILD_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.laneEntrypointMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.calls.push({ command, args: [...args], options })
            return { status: state.status }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === ENTRYPOINT_URL &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: MOCK_CHILD_URL }
    }
    return nextResolve(specifier, context)
  },
})

const { runTestLane } =
  await import('../../../../.vowen/scripts/test/lane-entrypoint.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('runTestLane forwards lane and explicit args to custom executor', () => {
  const calls: Array<{ command: string; args: string[] }> = []
  const exitCode = runTestLane('fast', {
    args: ['--filter=alpha', '--bail'],
    execute(command, args) {
      calls.push({ command, args })
      return 2
    },
  })

  assert.equal(exitCode, 2)
  assert.deepEqual(calls, [
    {
      command: process.execPath,
      args: [EXPECTED_TEST_SCRIPT, '--lane=fast', '--filter=alpha', '--bail'],
    },
  ])
})

test('runTestLane falls back to exit code 1 when executor returns null', () => {
  const exitCode = runTestLane('slow', {
    args: [],
    execute: () => null,
  })

  assert.equal(exitCode, 1)
})

test('runTestLane uses getScriptArgs and default spawnSync executor when options are omitted', t => {
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
    mockState.calls.length = 0
    mockState.status = 0
  })

  process.argv = [process.execPath, 'lane.mts', '--json', '--grep=smoke']
  mockState.calls.length = 0
  mockState.status = 0
  assert.equal(runTestLane('mid'), 0)
  assert.deepEqual(mockState.calls, [
    {
      command: process.execPath,
      args: [EXPECTED_TEST_SCRIPT, '--lane=mid', '--grep=smoke'],
      options: { stdio: 'inherit' },
    },
  ])

  mockState.status = null
  assert.equal(runTestLane('fast'), 1)
})
