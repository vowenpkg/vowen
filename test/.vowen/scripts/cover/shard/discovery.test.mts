import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

interface MockSpec {
  moduleId: string
  pool: string
  project: { name: string }
}

interface DiscoveryMockState {
  closeCalls: number
  createCalls: unknown[]
  globCalls: Array<string[] | undefined>
  globError: Error | undefined
  shardAssigned: MockSpec[] | undefined
  shardOption: unknown
  specs: MockSpec[]
}

const MOCK_KEY = Symbol.for('vowen.test.coverShardDiscoveryMocks')
const mockState: DiscoveryMockState = {
  closeCalls: 0,
  createCalls: [],
  globCalls: [],
  globError: undefined,
  shardAssigned: undefined,
  shardOption: undefined,
  specs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:discovery-vitest-node') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardDiscoveryMocks')]
          export async function createVitest(options) {
            state.createCalls.push(options)
            class MockSequencer {
              async shard(specifications) {
                return state.shardAssigned ?? specifications
              }
            }
            const context = {
              config: {
                shard: state.shardOption,
                sequence: { sequencer: MockSequencer },
              },
              async globTestSpecifications(filters) {
                state.globCalls.push(filters)
                if (state.globError) {
                  throw state.globError
                }
                return state.specs
              },
              async close() {
                state.closeCalls += 1
              },
            }
            return context
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/cover/shard/discovery.mts',
      ) &&
      specifier === 'vitest/node'
    ) {
      return { shortCircuit: true, url: 'mock:discovery-vitest-node' }
    }
    return nextResolve(specifier, context)
  },
})

const { discoverShardTests } =
  await import('../../../../../.vowen/scripts/cover/shard/discovery.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.closeCalls = 0
  mockState.createCalls.length = 0
  mockState.globCalls.length = 0
  mockState.globError = undefined
  mockState.shardAssigned = undefined
  mockState.shardOption = undefined
  mockState.specs = []
}

test('discoverShardTests returns all and sharded assigned tests and closes Vitest', async () => {
  resetMocks()
  const root = '/tmp/vowen-discovery-root'
  const specA: MockSpec = {
    moduleId: path.join(root, 'test/a.test.mts'),
    pool: 'forks',
    project: { name: 'unit' },
  }
  const specB: MockSpec = {
    moduleId: path.join(root, 'test/b.test.mts'),
    pool: 'threads',
    project: { name: 'integration' },
  }
  mockState.specs = [specA, specB]
  mockState.shardOption = { index: 1, count: 2 }
  mockState.shardAssigned = [specB]

  const result = await discoverShardTests({
    root,
    configFile: '.config/repo/vitest.config.mts',
    lane: 'fast',
    suite: 'main',
    vitestOptions: { shard: '1/2' },
    filters: ['test/'],
  })

  assert.equal(mockState.closeCalls, 1)
  assert.deepEqual(mockState.globCalls, [['test/']])
  assert.deepEqual(mockState.createCalls, [
    {
      shard: '1/2',
      root,
      config: path.resolve(root, '.config/repo/vitest.config.mts'),
      watch: false,
    },
  ])
  assert.deepEqual(result, {
    all: [
      {
        lane: 'fast',
        suite: 'main',
        project: 'unit',
        pool: 'forks',
        file: 'test/a.test.mts',
      },
      {
        lane: 'fast',
        suite: 'main',
        project: 'integration',
        pool: 'threads',
        file: 'test/b.test.mts',
      },
    ],
    assigned: [
      {
        lane: 'fast',
        suite: 'main',
        project: 'integration',
        pool: 'threads',
        file: 'test/b.test.mts',
      },
    ],
  })
})

test('discoverShardTests returns all specs when shard is unset and still closes on failure', async () => {
  resetMocks()
  const root = '/tmp/vowen-discovery-root'
  const specA: MockSpec = {
    moduleId: 'test/only.test.mts',
    pool: 'forks',
    project: { name: 'unit' },
  }
  mockState.specs = [specA]

  const unsharded = await discoverShardTests({
    root,
    configFile: 'vitest.config.mts',
    lane: 'mid',
    suite: 'isolated',
  })
  assert.equal(mockState.closeCalls, 1)
  assert.deepEqual(unsharded.assigned, unsharded.all)

  mockState.globError = new Error('glob failed')
  await assert.rejects(
    () =>
      discoverShardTests({
        root,
        configFile: 'vitest.config.mts',
        lane: 'slow',
        suite: 'main',
      }),
    { message: 'glob failed' },
  )
  assert.equal(mockState.closeCalls, 2)
})
