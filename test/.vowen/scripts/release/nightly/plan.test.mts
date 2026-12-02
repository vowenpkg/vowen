import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { RegistryLatestRead } from '../../../../../.vowen/scripts/lib/release-anchor.mts'

interface PlanMockState {
  fetchCargoNightlyVersionChecked: (
    name: string,
    target: string,
  ) => Promise<RegistryLatestRead>
  fetchNpmNightlyVersionChecked: (name: string) => Promise<RegistryLatestRead>
  rootPath: string
  runCapture: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.nightlyPlanMocks')

const mockState: PlanMockState = {
  fetchCargoNightlyVersionChecked: async () => ({
    latest: undefined,
    reachable: true,
  }),
  fetchNpmNightlyVersionChecked: async () => ({
    latest: undefined,
    reachable: true,
  }),
  rootPath: '/mock/repo/root',
  runCapture: async () => ({ code: 0, stdout: '' }),
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:nightly-plan-cargo-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nightlyPlanMocks')]
          export function fetchCargoNightlyVersionChecked(name, target) {
            return state.fetchCargoNightlyVersionChecked(name, target)
          }
        `,
      }
    }
    if (url === 'mock:nightly-plan-npm-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nightlyPlanMocks')]
          export function fetchNpmNightlyVersionChecked(name) {
            return state.fetchNpmNightlyVersionChecked(name)
          }
        `,
      }
    }
    if (url === 'mock:nightly-plan-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nightlyPlanMocks')]
          export const rootPath = state.rootPath
          export function runCapture(cmd, args, cwd) {
            return state.runCapture(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/release/nightly/plan.mts')
    ) {
      if (specifier === '../../registry/cargo/registry.mts') {
        return { shortCircuit: true, url: 'mock:nightly-plan-cargo-registry' }
      }
      if (specifier === '../../registry/npm/registry.mts') {
        return { shortCircuit: true, url: 'mock:nightly-plan-npm-registry' }
      }
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:nightly-plan-registry-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
})

const {
  NIGHTLY_PLAN_DEPS,
  currentNightlyTree,
  nightlyTargetFromManifest,
  planNightlyRelease,
  readPublishedNightlyTree,
} = await import('../../../../../.vowen/scripts/release/nightly/plan.mts')

const TREE_A = 'a'.repeat(40)
const TREE_B = 'b'.repeat(40)

test('nightlyTargetFromManifest keeps committed hints and bumps stable minor', () => {
  assert.equal(nightlyTargetFromManifest('1.4.0-nightly.20261128.3'), '1.4.0')
  assert.equal(nightlyTargetFromManifest('2.0.0-prerelease'), '2.0.0')
  assert.equal(nightlyTargetFromManifest('1.3.7'), '1.4.0')

  assert.throws(
    () => nightlyTargetFromManifest('1.3.0-alpha.1'),
    /Invalid nightly base\./,
  )
  assert.throws(
    () => nightlyTargetFromManifest(`1.${Number.MAX_SAFE_INTEGER}.0`),
    /Nightly target overflow\./,
  )
})

test('planNightlyRelease enforces registry reachability, pending reservation, and tree comparisons', async () => {
  await assert.rejects(
    () =>
      planNightlyRelease(
        {
          date: '20261129',
          ecosystem: 'npm',
          name: 'vowen',
          targetVersion: '1.4.0',
        },
        {
          currentTree: async () => TREE_A,
          previousVersion: async () => ({
            latest: undefined,
            reachable: false,
          }),
          publishedTree: async () => TREE_A,
        },
      ),
    /Nightly registry unavailable\./,
  )

  const reserved = await planNightlyRelease(
    {
      date: '20261129',
      ecosystem: 'npm',
      manifestVersion: '1.4.0-nightly.20261129.1',
      name: 'vowen',
      targetVersion: '1.4.0',
    },
    {
      currentTree: async () => TREE_A,
      previousVersion: async () => ({
        latest: '1.4.0-nightly.20261128.2',
        reachable: true,
      }),
      publishedTree: async () => TREE_A,
    },
  )
  assert.deepEqual(reserved, {
    reason:
      'Nightly 1.4.0-nightly.20261129.1 is reserved but not published; await approval or repair the reservation.',
  })

  let publishedLookups = 0
  const freshLine = await planNightlyRelease(
    {
      date: '20261129',
      ecosystem: 'cargo',
      manifestVersion: '1.3.0',
      name: 'vowen',
      targetVersion: '1.4.0',
    },
    {
      currentTree: async () => TREE_A,
      previousVersion: async () => ({
        latest: '1.3.0-nightly.20261128.4',
        reachable: true,
      }),
      publishedTree: async () => {
        publishedLookups += 1
        return TREE_A
      },
    },
  )
  assert.equal(publishedLookups, 0)
  assert.deepEqual(freshLine, {
    reason: 'Current tree changed since the previous published nightly.',
    version: '1.4.0-nightly.20261129.1',
  })

  const bumped = await planNightlyRelease(
    {
      date: '20261129',
      ecosystem: 'npm',
      manifestVersion: '1.4.0-nightly.20261129.1',
      name: 'vowen',
      targetVersion: '1.4.0',
    },
    {
      currentTree: async () => TREE_B,
      previousVersion: async () => ({
        latest: '1.4.0-nightly.20261129.1',
        reachable: true,
      }),
      publishedTree: async version => {
        assert.equal(version, '1.4.0-nightly.20261129.1')
        return TREE_A
      },
    },
  )
  assert.deepEqual(bumped, {
    reason: 'Current tree changed since the previous published nightly.',
    version: '1.4.0-nightly.20261129.2',
  })
})

test('readPublishedNightlyTree validates versions, fetches tags, and resolves tree SHA', async () => {
  await assert.rejects(
    () => readPublishedNightlyTree('1.4.0-nightly.20261129.0'),
    /Invalid published nightly\./,
  )

  mockState.runCapture = async () => ({ code: 128, stdout: '' })
  await assert.rejects(
    () => readPublishedNightlyTree('1.4.0-nightly.20261129.1'),
    /Previous nightly tag missing\./,
  )

  mockState.runCapture = async (_cmd, args) => {
    if (args[0] === 'fetch') {
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: '' }
  }
  await assert.rejects(
    () => readPublishedNightlyTree('1.4.0-nightly.20261129.1'),
    /Previous nightly tree unreadable\./,
  )

  mockState.runCapture = async (_cmd, args) => {
    if (args[0] === 'fetch') {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: 'not-a-sha\n' }
  }
  await assert.rejects(
    () => readPublishedNightlyTree('1.4.0-nightly.20261129.1'),
    /Previous nightly tree unreadable\./,
  )

  const calls: Array<{ args: string[]; cmd: string; cwd: string }> = []
  mockState.runCapture = async (cmd, args, cwd) => {
    calls.push({ args, cmd, cwd })
    if (args[0] === 'fetch') {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: `${TREE_A}\n` }
  }
  const sha = await readPublishedNightlyTree('1.4.0-nightly.20261129.1')
  assert.equal(sha, TREE_A)
  assert.deepEqual(calls, [
    {
      args: [
        'fetch',
        '--no-tags',
        'origin',
        'refs/tags/v1.4.0-nightly.20261129.1',
      ],
      cmd: 'git',
      cwd: '/mock/repo/root',
    },
    {
      args: ['rev-parse', 'FETCH_HEAD^{tree}'],
      cmd: 'git',
      cwd: '/mock/repo/root',
    },
  ])
})

test('currentNightlyTree and NIGHTLY_PLAN_DEPS resolve HEAD tree and registry versions', async () => {
  mockState.runCapture = async () => ({ code: 1, stdout: '' })
  await assert.rejects(
    () => currentNightlyTree(),
    /Current nightly tree unreadable\./,
  )

  mockState.runCapture = async () => ({ code: 0, stdout: 'bad-sha\n' })
  await assert.rejects(
    () => currentNightlyTree(),
    /Current nightly tree unreadable\./,
  )

  mockState.runCapture = async (cmd, args, cwd) => {
    assert.equal(cmd, 'git')
    assert.deepEqual(args, ['rev-parse', 'HEAD^{tree}'])
    assert.equal(cwd, '/mock/repo/root')
    return { code: 0, stdout: `${TREE_B}\n` }
  }
  assert.equal(await NIGHTLY_PLAN_DEPS.currentTree(), TREE_B)
  assert.equal(NIGHTLY_PLAN_DEPS.publishedTree, readPublishedNightlyTree)

  mockState.fetchNpmNightlyVersionChecked = async name => {
    assert.equal(name, 'vowen')
    return { latest: '1.4.0-nightly.20261129.1', reachable: true }
  }
  mockState.fetchCargoNightlyVersionChecked = async (name, target) => {
    assert.equal(name, 'vowen-cli')
    assert.equal(target, '1.4.0')
    return { latest: '1.4.0-nightly.20261129.2', reachable: true }
  }

  assert.deepEqual(
    await NIGHTLY_PLAN_DEPS.previousVersion('vowen', '1.4.0', 'npm'),
    { latest: '1.4.0-nightly.20261129.1', reachable: true },
  )
  assert.deepEqual(
    await NIGHTLY_PLAN_DEPS.previousVersion('vowen-cli', '1.4.0', 'cargo'),
    { latest: '1.4.0-nightly.20261129.2', reachable: true },
  )
})
