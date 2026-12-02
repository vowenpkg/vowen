import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface AncestryMockState {
  gitCalls: Array<{ checkout: string; args: readonly string[] }>
  gitImpl: (checkout: string, args: readonly string[]) => string
  spawnCalls: SpawnCall[]
  spawnResults: Array<{
    error?: Error | undefined
    status: number | null
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.lockstepCandidateAncestryMocks')
const mockState: AncestryMockState = {
  gitCalls: [],
  gitImpl: () => '',
  spawnCalls: [],
  spawnResults: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:lockstep-ancestry-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepCandidateAncestryMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            const next = state.spawnResults.shift() ?? { status: 0 }
            return {
              error: next.error,
              status: next.status,
              stdout: '',
              stderr: '',
            }
          }
        `,
      }
    }
    if (url === 'mock:lockstep-ancestry-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepCandidateAncestryMocks')]
          export function gitIn(checkout, args) {
            state.gitCalls.push({ checkout, args })
            return state.gitImpl(checkout, args)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/lockstep/candidate/ancestry.mts',
      )
    ) {
      if (specifier === '../../process/child-process.mts') {
        return {
          shortCircuit: true,
          url: 'mock:lockstep-ancestry-child-process',
        }
      }
      if (specifier === '../git.mts') {
        return { shortCircuit: true, url: 'mock:lockstep-ancestry-git' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { fetchLockstepCandidateHistory, resolveLockstepCandidateAncestry } =
  await import('../../../../../.vowen/scripts/lockstep/candidate/ancestry.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('fetchLockstepCandidateHistory fetches shallow-exclude then deepen=1 and succeeds when both exit 0', () => {
  mockState.spawnCalls.length = 0
  mockState.spawnResults = [{ status: 0 }, { status: 0 }]

  const ok = fetchLockstepCandidateHistory(
    '/tmp/checkout',
    'candidate-sha',
    'v1.0.0',
  )
  assert.equal(ok, true)
  assert.deepEqual(mockState.spawnCalls, [
    {
      args: [
        '-C',
        '/tmp/checkout',
        'fetch',
        '--quiet',
        '--no-tags',
        '--shallow-exclude=refs/tags/v1.0.0',
        'origin',
        'candidate-sha',
      ],
      command: 'git',
      options: { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30_000 },
    },
    {
      args: [
        '-C',
        '/tmp/checkout',
        'fetch',
        '--quiet',
        '--no-tags',
        '--deepen=1',
        'origin',
        'candidate-sha',
      ],
      command: 'git',
      options: { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30_000 },
    },
  ])
})

test('fetchLockstepCandidateHistory returns false on spawn error or non-zero exit', () => {
  mockState.spawnCalls.length = 0
  mockState.spawnResults = [{ error: new Error('ENOENT'), status: null }]
  assert.equal(
    fetchLockstepCandidateHistory('/tmp/checkout', 'cand', 'v1.0.0'),
    false,
  )
  assert.equal(mockState.spawnCalls.length, 1)

  mockState.spawnCalls.length = 0
  mockState.spawnResults = [{ status: 0 }, { status: 128 }]
  assert.equal(
    fetchLockstepCandidateHistory('/tmp/checkout', 'cand', 'v1.0.0'),
    false,
  )
  assert.equal(mockState.spawnCalls.length, 2)
})

test('resolveLockstepCandidateAncestry returns baseline directly when merge-base matches baseline', () => {
  const gitCalls: Array<{ checkout: string; args: readonly string[] }> = []
  const result = resolveLockstepCandidateAncestry(
    '/tmp/checkout',
    'base-sha',
    'cand-sha',
    {
      baselineTag: 'v1.0.0',
      git(checkout, args) {
        gitCalls.push({ checkout, args })
        return 'base-sha\n'
      },
    },
  )
  assert.equal(result, 'base-sha')
  assert.deepEqual(gitCalls, [
    { checkout: '/tmp/checkout', args: ['merge-base', 'base-sha', 'cand-sha'] },
  ])
})

test('resolveLockstepCandidateAncestry returns undefined when merge-base throws and offline/no-baselineTag skips fetch', () => {
  const git = () => {
    throw new Error('no merge base')
  }

  assert.equal(
    resolveLockstepCandidateAncestry('/tmp/checkout', 'base', 'cand', {
      baselineTag: 'v1.0.0',
      git,
      offline: true,
    }),
    undefined,
  )
  assert.equal(
    resolveLockstepCandidateAncestry('/tmp/checkout', 'base', 'cand', {
      git,
    }),
    undefined,
  )
})

test('resolveLockstepCandidateAncestry skips fetch when repository is not shallow', () => {
  mockState.spawnCalls.length = 0
  const result = resolveLockstepCandidateAncestry(
    '/tmp/checkout',
    'base-sha',
    'cand-sha',
    {
      baselineTag: 'v1.0.0',
      git(_checkout, args) {
        if (args[0] === 'merge-base') {
          return 'other-sha\n'
        }
        return 'false\n'
      },
    },
  )
  assert.equal(result, 'other-sha')
  assert.equal(mockState.spawnCalls.length, 0)
})

test('resolveLockstepCandidateAncestry returns undefined when shallow history fetch fails', () => {
  mockState.spawnCalls.length = 0
  mockState.spawnResults = [{ status: 1 }]
  const result = resolveLockstepCandidateAncestry(
    '/tmp/checkout',
    'base-sha',
    'cand-sha',
    {
      baselineTag: 'v1.0.0',
      git(_checkout, args) {
        if (args[0] === 'merge-base') {
          return 'other-sha\n'
        }
        return 'true\n'
      },
    },
  )
  assert.equal(result, undefined)
  assert.equal(mockState.spawnCalls.length, 1)
})

test('resolveLockstepCandidateAncestry deepens shallow repo and re-runs merge-base using default gitIn', () => {
  mockState.gitCalls.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnResults = [{ status: 0 }, { status: 0 }]

  let mergeBaseCalls = 0
  mockState.gitImpl = (_checkout, args) => {
    if (args[0] === 'merge-base') {
      mergeBaseCalls += 1
      if (mergeBaseCalls === 1) {
        throw new Error('shallow')
      }
      return 'base-sha\n'
    }
    return 'true\n'
  }

  const result = resolveLockstepCandidateAncestry(
    '/tmp/checkout',
    'base-sha',
    'cand-sha',
    { baselineTag: 'v1.0.0' },
  )
  assert.equal(result, 'base-sha')
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.gitCalls, [
    { checkout: '/tmp/checkout', args: ['merge-base', 'base-sha', 'cand-sha'] },
    {
      checkout: '/tmp/checkout',
      args: ['rev-parse', '--is-shallow-repository'],
    },
    { checkout: '/tmp/checkout', args: ['merge-base', 'base-sha', 'cand-sha'] },
  ])
})
