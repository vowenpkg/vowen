import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface ChecksMockState {
  calls: Array<{ args: readonly string[]; command: string }>
  handler: (
    command: string,
    args: readonly string[],
  ) => Promise<{ code: number; stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.prCareChecksMocks')
const mockState: ChecksMockState = {
  calls: [],
  handler: async () => ({ code: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pr-care-checks-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prCareChecksMocks')]
          export async function spawn(command, args = []) {
            state.calls.push({ command, args })
            return state.handler(command, args)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/pr/care/gh.mts') &&
      specifier === '../../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:pr-care-checks-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const { checksVerdict, parseChecksOutput, pollChecks } =
  await import('../../../../../../.vowen/scripts/github/pr/care/checks.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('parseChecksOutput parses tab-separated lines and skips malformed rows', () => {
  const stdout = [
    'lint\tpass\t10s\thttps://example.com/1',
    'unit\tfail\t5s',
    'build\tpending',
    '',
    'no-tabs-here',
    '\tpass',
  ].join('\r\n')

  assert.deepEqual(parseChecksOutput(stdout), [
    { name: 'lint', state: 'pass' },
    { name: 'unit', state: 'fail' },
    { name: 'build', state: 'pending' },
  ])
})

test('checksVerdict classifies failing, pending, and settled checks', () => {
  assert.deepEqual(
    checksVerdict([
      { name: 'lint', state: 'pass' },
      { name: 'docs', state: 'skipping' },
      { name: 'unit', state: 'fail' },
      { name: 'e2e', state: 'pending' },
    ]),
    {
      failing: ['unit'],
      pending: ['e2e'],
      settled: false,
    },
  )

  assert.deepEqual(
    checksVerdict([
      { name: 'lint', state: 'pass' },
      { name: 'unit', state: 'fail' },
    ]),
    {
      failing: ['unit'],
      pending: [],
      settled: true,
    },
  )
})

test('pollChecks returns immediately when settled on first poll', async () => {
  const seenArgs: Array<readonly string[]> = []
  let sleeps = 0
  const verdict = await pollChecks({
    gh: async args => {
      seenArgs.push(args)
      return { exitCode: 0, stdout: 'lint\tpass\nunit\tfail\n' }
    },
    pr: 42,
    repo: 'owner/repo',
    sleep: async () => {
      sleeps += 1
    },
  })

  assert.deepEqual(seenArgs, [['pr', 'checks', '42', '--repo', 'owner/repo']])
  assert.equal(sleeps, 0)
  assert.deepEqual(verdict, {
    failing: ['unit'],
    pending: [],
    settled: true,
  })
})

test('pollChecks polls with default intervalMs until settled', async () => {
  let attempt = 0
  const sleepDurations: number[] = []
  const verdict = await pollChecks({
    gh: async () => {
      attempt += 1
      return {
        exitCode: 0,
        stdout: attempt < 2 ? 'build\tpending\n' : 'build\tpass\n',
      }
    },
    maxPolls: 3,
    pr: 7,
    repo: 'o/r',
    sleep: async ms => {
      sleepDurations.push(ms)
    },
  })

  assert.equal(attempt, 2)
  assert.deepEqual(sleepDurations, [60_000])
  assert.deepEqual(verdict, {
    failing: [],
    pending: [],
    settled: true,
  })
})

test('pollChecks stops after maxPolls and returns unsettled verdict', async () => {
  const sleepDurations: number[] = []
  const verdict = await pollChecks({
    gh: async () => ({ exitCode: 0, stdout: 'ci\tpending\ntest\tfail\n' }),
    intervalMs: 250,
    maxPolls: 2,
    pr: 9,
    repo: 'o/r',
    sleep: async ms => {
      sleepDurations.push(ms)
    },
  })

  assert.deepEqual(sleepDurations, [250, 250])
  assert.deepEqual(verdict, {
    failing: ['test'],
    pending: ['ci'],
    settled: false,
  })

  const zeroPolls = await pollChecks({
    gh: async () => {
      throw new Error('should not run')
    },
    maxPolls: 0,
    pr: 9,
    repo: 'o/r',
  })
  assert.deepEqual(zeroPolls, {
    failing: [],
    pending: [],
    settled: false,
  })
})

test('pollChecks uses default runGh and default setTimeout sleep when omitted', async () => {
  mockState.calls.length = 0
  let count = 0
  mockState.handler = async () => {
    count += 1
    return {
      code: 0,
      stdout: count === 1 ? 'ci\tpending\n' : 'ci\tpass\n',
    }
  }

  const verdict = await pollChecks({
    intervalMs: 1,
    maxPolls: 2,
    pr: 11,
    repo: 'o/r',
  })
  assert.equal(mockState.calls.length, 2)
  assert.deepEqual(verdict, { failing: [], pending: [], settled: true })
})
