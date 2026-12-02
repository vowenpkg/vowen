import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface BalanceMockState {
  profileCalls: unknown[]
  profileResult: { exitCode: number }
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.coverBalanceMocks')
const mockState: BalanceMockState = {
  profileCalls: [],
  profileResult: { exitCode: 0 },
  runMainCalls: [],
  scriptArgs: ['fast'],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const REPO_ROOT_FIXTURE = '/tmp/vowen-cover-balance-root'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:balance-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverBalanceMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:balance-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:balance-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = ${JSON.stringify(REPO_ROOT_FIXTURE)}`,
      }
    }
    if (url === 'mock:balance-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverBalanceMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:balance-profile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverBalanceMocks')]
          export async function runTestProfile(options) {
            state.profileCalls.push(options)
            return state.profileResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/balance.mts')) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:balance-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:balance-is-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:balance-paths' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:balance-run-main' }
      }
      if (specifier === '../test/profile.mts') {
        return { shortCircuit: true, url: 'mock:balance-profile' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { coverBalanceProfileOptions, main, runCoverBalance } =
  await import('../../../../.vowen/scripts/cover/balance.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.profileCalls.length = 0
  mockState.profileResult = { exitCode: 0 }
  mockState.scriptArgs = ['fast']
}

test('coverBalanceProfileOptions builds measurement profile options for each lane', () => {
  for (const lane of ['fast', 'mid', 'slow'] as const) {
    assert.deepEqual(coverBalanceProfileOptions(lane), {
      command: [
        'node',
        '.vowen/scripts/cover/run.mts',
        '--measure',
        '--lane',
        lane,
      ],
      cwd: REPO_ROOT_FIXTURE,
      runs: 1,
      timingOnly: false,
      vitestWorkers: true,
    })
  }
})

test('runCoverBalance forwards options to runTestProfile', async () => {
  resetMocks()
  mockState.profileResult = { exitCode: 7 }

  const report = await runCoverBalance('mid')

  assert.deepEqual(report, { exitCode: 7 })
  assert.deepEqual(mockState.profileCalls, [coverBalanceProfileOptions('mid')])
})

test('main parses script lane and returns runTestProfile exitCode', async () => {
  resetMocks()
  mockState.scriptArgs = ['slow']
  mockState.profileResult = { exitCode: 3 }

  const exitCode = await main()

  assert.equal(exitCode, 3)
  assert.deepEqual(mockState.profileCalls, [coverBalanceProfileOptions('slow')])
})

test('main rejects when script arguments do not name a single valid lane', async () => {
  resetMocks()
  mockState.scriptArgs = ['invalid']

  await assert.rejects(() => main(), {
    message: /Gate lane is invalid\./,
  })
  assert.deepEqual(mockState.profileCalls, [])
})

test('isMainModule registers entrypoint with runMain and invokes main()', async () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /pnpm run cover:balance <fast\|mid\|slow>/)

  mockState.scriptArgs = ['fast']
  mockState.profileResult = { exitCode: 0 }
  const code = await entry.fn()
  assert.equal(code, 0)
  assert.deepEqual(mockState.profileCalls, [coverBalanceProfileOptions('fast')])
})
