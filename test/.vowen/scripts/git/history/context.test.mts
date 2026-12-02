import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { RepositoryAdminAccess } from '../../../../../.vowen/scripts/github/admin/access.mts'
import type { VowenRoster } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'

interface ContextMockState {
  accessCalls: Array<Record<string, unknown>>
  adminAccess: RepositoryAdminAccess | undefined
  defaultBranch: string
  originSlug: string
  originThrows: boolean
  roster: VowenRoster | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.historyContextMocks')
const mockState: ContextMockState = {
  accessCalls: [],
  adminAccess: undefined,
  defaultBranch: 'main',
  originSlug: '',
  originThrows: false,
  roster: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:history-context-push-admin') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyContextMocks')]
          export function originRepoSlug() {
            if (state.originThrows) {
              throw new Error('git failed')
            }
            return state.originSlug
          }
        `,
      }
    }
    if (url === 'mock:history-context-roster') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyContextMocks')]
          export function loadRosterFromRepo() {
            return state.roster
          }
        `,
      }
    }
    if (url === 'mock:history-context-access') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyContextMocks')]
          export function readRepositoryAdminAccess(config) {
            state.accessCalls.push(config)
            return state.adminAccess
          }
        `,
      }
    }
    if (url === 'mock:history-context-branch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyContextMocks')]
          export function resolveDefaultBranch() {
            return state.defaultBranch
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/git/history/context.mts')
    ) {
      if (specifier.endsWith('/push-admin.mts')) {
        return { shortCircuit: true, url: 'mock:history-context-push-admin' }
      }
      if (specifier.endsWith('/vowen-roster.mts')) {
        return { shortCircuit: true, url: 'mock:history-context-roster' }
      }
      if (specifier.endsWith('/github/admin/access.mts')) {
        return { shortCircuit: true, url: 'mock:history-context-access' }
      }
      if (specifier.endsWith('/git-branch.mts')) {
        return { shortCircuit: true, url: 'mock:history-context-branch' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { readRepositoryHistoryPolicy } =
  await import('../../../../../.vowen/scripts/git/history/context.mts')

function resetState() {
  mockState.accessCalls = []
  mockState.adminAccess = undefined
  mockState.defaultBranch = 'main'
  mockState.originSlug = ''
  mockState.originThrows = false
  mockState.roster = undefined
}

test('readRepositoryHistoryPolicy rejects missing or malformed origin slugs', () => {
  resetState()
  mockState.originSlug = ''
  assert.deepEqual(readRepositoryHistoryPolicy('/tmp/repo'), {
    policy: { mode: 'none', reason: 'A matching origin is required.' },
  })

  mockState.originSlug = 'owner-only'
  assert.deepEqual(readRepositoryHistoryPolicy('/tmp/repo'), {
    policy: { mode: 'none', reason: 'A matching origin is required.' },
  })

  mockState.originSlug = 'owner/'
  assert.deepEqual(readRepositoryHistoryPolicy('/tmp/repo'), {
    policy: { mode: 'none', reason: 'A matching origin is required.' },
  })
})

test('readRepositoryHistoryPolicy rejects repos missing from roster or mismatched owner', () => {
  resetState()
  mockState.originSlug = 'example-org/demo'
  mockState.roster = undefined
  assert.deepEqual(readRepositoryHistoryPolicy('/tmp/repo'), {
    policy: { mode: 'none', reason: 'Repository is not a vowen member.' },
  })

  mockState.roster = {
    repos: [
      { owner: 'other-org', name: 'demo', publishes: ['none'] },
      { name: 'different', publishes: ['none'] },
    ],
  }
  assert.deepEqual(readRepositoryHistoryPolicy('/tmp/repo'), {
    policy: { mode: 'none', reason: 'Repository is not a vowen member.' },
  })
})

test('readRepositoryHistoryPolicy resolves member policy, access branch, and default branch fallback', () => {
  resetState()
  mockState.originSlug = 'Example-Org/Demo'
  mockState.roster = {
    repos: [
      {
        name: 'demo',
        optIns: ['squash-history'],
        publishes: ['js'],
      },
    ],
  }
  mockState.adminAccess = {
    admin: true,
    branch: 'trunk',
    checkedAt: 100,
    host: 'github.com',
    login: 'alice',
    repository: 'Example-Org/Demo',
    repositoryAdmin: true,
    visibility: 'private',
  }

  const withAccess = readRepositoryHistoryPolicy('/tmp/repo', {
    refresh: true,
    now: 200,
  })
  assert.equal(withAccess.branch, 'trunk')
  assert.equal(withAccess.repositorySlug, 'Example-Org/Demo')
  assert.deepEqual(withAccess.policy, {
    mode: 'squash',
    reason: 'Private repository opted into squashing.',
  })
  assert.deepEqual(mockState.accessCalls, [
    {
      host: 'github.com',
      owner: 'Example-Org',
      repo: 'Demo',
      refresh: true,
      now: 200,
    },
  ])

  resetState()
  mockState.originSlug = 'custom-org/widget'
  mockState.defaultBranch = 'develop'
  mockState.roster = {
    repos: [
      {
        owner: 'Custom-Org',
        name: 'Widget',
        publishes: ['none'],
      },
    ],
  }
  mockState.adminAccess = undefined

  const withoutAccess = readRepositoryHistoryPolicy('/tmp/repo')
  assert.equal(withoutAccess.branch, 'develop')
  assert.equal(withoutAccess.access, undefined)
  assert.deepEqual(withoutAccess.policy, {
    mode: 'none',
    reason: 'Repository visibility is not supported.',
  })
})

test('readRepositoryHistoryPolicy returns unavailable policy when probing throws', () => {
  resetState()
  mockState.originThrows = true
  assert.deepEqual(readRepositoryHistoryPolicy('/tmp/repo'), {
    policy: { mode: 'none', reason: 'History policy is unavailable.' },
  })
})
