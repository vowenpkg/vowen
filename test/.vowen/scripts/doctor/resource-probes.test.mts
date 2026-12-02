import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  ResourceSweepOptions,
  ResourceSweepParseResult,
  ResourceSweepReport,
} from '../../../../.vowen/scripts/process/resource-sweep.mts'

interface ResourceProbesMockState {
  parseImpl?:
    | ((args: readonly string[]) => ResourceSweepParseResult)
    | undefined
  parseCalls: Array<readonly string[]>
  runCalls: ResourceSweepOptions[]
  runImpl?:
    | ((config: ResourceSweepOptions) => Promise<ResourceSweepReport>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.resource-probes.test.mocks')
const mockState: ResourceProbesMockState = {
  parseCalls: [],
  runCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'doctor/resource-probes.mts'),
).href
const RESOURCE_SWEEP_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/resource-sweep.mts'),
).href
const MOCK_QUERY = '?resource-probes-mock=1'
const MOCKED_SWEEP_URL = `${RESOURCE_SWEEP_URL}${MOCK_QUERY}`

const WRAPPER_SOURCE = `
import * as real from '${RESOURCE_SWEEP_URL}'
const state = globalThis[Symbol.for('vowen.resource-probes.test.mocks')]
export function parseResourceSweepArgs(args) {
  state.parseCalls.push(args)
  return state.parseImpl ? state.parseImpl(args) : real.parseResourceSweepArgs(args)
}
export async function runResourceSweep(config) {
  state.runCalls.push(config)
  if (state.runImpl) {
    return state.runImpl(config)
  }
  return {
    budgetMs: config.budgetMs ?? 15000,
    candidate: [],
    duplicate: [],
    errors: [],
    exited: [],
    fix: config.fix ?? false,
    highDescriptorConsumers: [],
    host: { loadAverage: [0, 0, 0], totalMemoryKb: 0 },
    largestConsumers: [],
    polls: 0,
    processCount: 0,
    protected: [],
    protectedWaitExpired: false,
    sampledRssKb: 0,
    selected: [],
    signalled: [],
    survivors: [],
    system: [],
    timedOut: false,
    unknown: [],
    zombie: [],
  }
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RESOURCE_SWEEP_URL) {
        return { ...resolved, url: MOCKED_SWEEP_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCKED_SWEEP_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const { runDoctorResourceProbes } =
  await import('../../../../.vowen/scripts/doctor/resource-probes.mts')

function makeReport(
  overrides: Partial<ResourceSweepReport> = {},
): ResourceSweepReport {
  return {
    budgetMs: 15_000,
    candidate: [],
    duplicate: [],
    errors: [],
    exited: [],
    fix: true,
    highDescriptorConsumers: [],
    host: { loadAverage: [0, 0, 0], totalMemoryKb: 1024 },
    largestConsumers: [],
    polls: 0,
    processCount: 0,
    protected: [],
    protectedWaitExpired: false,
    sampledRssKb: 0,
    selected: [],
    signalled: [],
    survivors: [],
    system: [],
    timedOut: false,
    unknown: [],
    zombie: [],
    ...overrides,
  } as ResourceSweepReport
}

function resetMocks(): void {
  mockState.parseCalls = []
  mockState.parseImpl = undefined
  mockState.runCalls = []
  mockState.runImpl = undefined
}

test('runDoctorResourceProbes returns exitCode 0 when sweep completes without timeout or errors', async () => {
  resetMocks()
  const report = makeReport({ budgetMs: 5000, fix: false })
  mockState.runImpl = async () => report

  const result = await runDoctorResourceProbes({
    args: ['--resources', '--dry-run', '--budget-ms', '5000'],
    repoRoot: '/tmp/fake-repo',
  })

  assert.deepEqual(mockState.parseCalls, [
    ['--resources', '--dry-run', '--budget-ms', '5000'],
  ])
  assert.deepEqual(mockState.runCalls, [
    { budgetMs: 5000, fix: false, repoRoot: '/tmp/fake-repo' },
  ])
  assert.deepEqual(result, {
    data: { resources: report },
    exitCode: 0,
  })
})

test('runDoctorResourceProbes returns exitCode 1 when sweep times out or records errors', async () => {
  resetMocks()
  const timedOutReport = makeReport({ timedOut: true })
  mockState.runImpl = async () => timedOutReport

  const timedOutResult = await runDoctorResourceProbes({
    args: ['--resources'],
    repoRoot: '/tmp/fake-repo',
  })
  assert.equal(timedOutResult.exitCode, 1)
  assert.deepEqual(timedOutResult.data, { resources: timedOutReport })

  resetMocks()
  const errorReport = makeReport({ errors: ['ps failed'] })
  mockState.runImpl = async () => errorReport

  const errorResult = await runDoctorResourceProbes({
    args: ['--resources'],
    repoRoot: '/tmp/fake-repo',
  })
  assert.equal(errorResult.exitCode, 1)
  assert.deepEqual(errorResult.data, { resources: errorReport })
})

test('runDoctorResourceProbes propagates parseResourceSweepArgs validation errors', async () => {
  resetMocks()
  await assert.rejects(
    runDoctorResourceProbes({
      args: ['--dry-run'],
      repoRoot: '/tmp/fake-repo',
    }),
    { message: 'Resource sweep requires --resources.' },
  )
  assert.equal(mockState.runCalls.length, 0)
})
