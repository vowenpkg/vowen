import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach, describe } from 'node:test'

const spawnCalls: Array<{
  command: string
  args: readonly string[]
}> = []

let nextSpawnResult: { code: number; stdout: string; stderr: string } = {
  code: 1,
  stdout: '',
  stderr: '',
}

const SPAWN_STATE_KEY = Symbol.for('vowen.test.autoMerge.spawnState')
;(globalThis as Record<PropertyKey, unknown>)[SPAWN_STATE_KEY] = {
  calls: spawnCalls,
  getResult: () => nextSpawnResult,
}

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const key = Symbol.for('vowen.test.autoMerge.spawnState')
export async function spawn(command, args) {
  const state = globalThis[key]
  state.calls.push({ command, args })
  return state.getResult()
}
`)}`

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/pr/care/gh.mts') &&
      specifier === '../../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

const { createAutoMergeRunner, enableAuthoredAutoMerge } =
  await import('../../../../../../.vowen/scripts/github/pr/care/auto-merge.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[SPAWN_STATE_KEY]
  hooks.deregister()
})

interface MockPrOptions {
  id?: string
  number?: number
  title?: string
  url?: string
  nameWithOwner?: string
  viewerPermission?: string
  viewerDefaultMergeMethod?: string
  viewerCanEnableAutoMerge?: boolean
  autoMergeRequest?: { enabledAt: string } | null
  mergeStateStatus?: string
  mergeable?: string
}

function makePrNode(overrides: MockPrOptions = {}) {
  return {
    id: overrides.id ?? 'PR_node_1',
    number: overrides.number ?? 101,
    title: overrides.title ?? 'chore: update dependencies',
    url: overrides.url ?? 'https://github.com/acme/repo/pull/101',
    repository: {
      nameWithOwner: overrides.nameWithOwner ?? 'acme/repo',
      viewerPermission: overrides.viewerPermission ?? 'WRITE',
      viewerDefaultMergeMethod: overrides.viewerDefaultMergeMethod ?? 'SQUASH',
    },
    viewerCanEnableAutoMerge: overrides.viewerCanEnableAutoMerge ?? true,
    autoMergeRequest:
      overrides.autoMergeRequest === undefined
        ? null
        : overrides.autoMergeRequest,
    mergeStateStatus: overrides.mergeStateStatus ?? 'BLOCKED',
    mergeable: overrides.mergeable ?? 'MERGEABLE',
  }
}

function makeSearchResponse(
  edges: Array<{ cursor: string; node: ReturnType<typeof makePrNode> }>,
  pageInfo: { hasNextPage: boolean; endCursor: string | null } = {
    hasNextPage: false,
    endCursor: null,
  },
) {
  return {
    data: {
      search: {
        pageInfo,
        edges,
      },
    },
  }
}

describe('auto-merge', () => {
  beforeEach(() => {
    spawnCalls.length = 0
    nextSpawnResult = { code: 1, stdout: '', stderr: '' }
  })

  test('createAutoMergeRunner delegates to ghGraphql with provided gh runner', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auto-merge-'))
    const prevTmpdir = process.env['TMPDIR']
    process.env['TMPDIR'] = tmpDir
    t.after(() => {
      if (prevTmpdir === undefined) {
        delete process.env['TMPDIR']
      } else {
        process.env['TMPDIR'] = prevTmpdir
      }
      rmSync(tmpDir, { recursive: true, force: true })
    })

    const receivedArgs: Array<readonly string[]> = []
    const runner = createAutoMergeRunner(async args => {
      receivedArgs.push(args)
      return {
        exitCode: 0,
        stdout: JSON.stringify({ data: { viewer: { login: 'bot' } } }),
      }
    })

    const result = await runner('query { viewer { login } }', { org: 'acme' })
    assert.deepEqual(result, { data: { viewer: { login: 'bot' } } })
    assert.equal(receivedArgs.length, 1)
    assert.equal(receivedArgs[0]?.[0], 'api')
    assert.equal(receivedArgs[0]?.[1], 'graphql')
    assert.equal(receivedArgs[0]?.[2], '--input')
  })

  test('enableAuthoredAutoMerge uses default runner when omitted', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auto-merge-def-'))
    const prevTmpdir = process.env['TMPDIR']
    process.env['TMPDIR'] = tmpDir
    t.after(() => {
      if (prevTmpdir === undefined) {
        delete process.env['TMPDIR']
      } else {
        process.env['TMPDIR'] = prevTmpdir
      }
      rmSync(tmpDir, { recursive: true, force: true })
    })

    nextSpawnResult = {
      code: 0,
      stdout: JSON.stringify(makeSearchResponse([])),
      stderr: '',
    }

    const results = await enableAuthoredAutoMerge('acme')
    assert.deepEqual(results, [])
    assert.equal(spawnCalls.length, 1)
    assert.equal(spawnCalls[0]?.command, 'gh')
  })

  test('records search failures for Error and non-Error throws', async () => {
    const errorResults = await enableAuthoredAutoMerge('acme', async () => {
      throw new Error('rate limited')
    })
    assert.deepEqual(errorResults, [
      {
        number: 0,
        repository: 'acme',
        status: 'failed',
        detail: 'rate limited',
      },
    ])

    const nonErrorResults = await enableAuthoredAutoMerge('acme', async () => {
      throw 'unexpected failure'
    })
    assert.deepEqual(nonErrorResults, [
      {
        number: 0,
        repository: 'acme',
        status: 'failed',
        detail: 'GitHub search failed.',
      },
    ])
  })

  test('fails when search response is null or malformed', async () => {
    const nullResults = await enableAuthoredAutoMerge('acme', async () => null)
    assert.deepEqual(nullResults, [
      {
        number: 0,
        repository: 'acme',
        status: 'failed',
        detail: 'Could not read the authored open PR page.',
      },
    ])

    const malformedResults = await enableAuthoredAutoMerge(
      'acme',
      async () => ({
        data: { search: {} },
      }),
    )
    assert.deepEqual(malformedResults, [
      {
        number: 0,
        repository: 'acme',
        status: 'failed',
        detail: 'Could not read the authored open PR page.',
      },
    ])
  })

  test('filters outside org, handles already-enabled, permissions, eligibility, and merge methods', async () => {
    const edges = [
      {
        cursor: 'c1',
        node: makePrNode({
          number: 1,
          nameWithOwner: 'other-org/repo',
        }),
      },
      {
        cursor: 'c2',
        node: makePrNode({
          number: 2,
          nameWithOwner: 'acme/alpha',
          autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' },
        }),
      },
      {
        cursor: 'c3',
        node: makePrNode({
          number: 3,
          nameWithOwner: 'acme/beta',
          viewerPermission: 'READ',
        }),
      },
      {
        cursor: 'c4',
        node: makePrNode({
          number: 4,
          nameWithOwner: 'acme/gamma',
          viewerPermission: 'MAINTAIN',
          viewerCanEnableAutoMerge: false,
          mergeStateStatus: 'DIRTY',
          mergeable: 'CONFLICTING',
        }),
      },
      {
        cursor: 'c5',
        node: makePrNode({
          number: 5,
          nameWithOwner: 'acme/delta',
          viewerPermission: 'ADMIN',
          viewerDefaultMergeMethod: 'FAST_FORWARD',
        }),
      },
    ]

    const results = await enableAuthoredAutoMerge('acme', async () =>
      makeSearchResponse(edges),
    )

    assert.deepEqual(results, [
      {
        number: 2,
        repository: 'acme/alpha',
        status: 'already-enabled',
        detail: 'Auto-merge is already enabled.',
      },
      {
        number: 3,
        repository: 'acme/beta',
        status: 'skipped',
        detail: 'The authenticated user cannot write to this repository.',
      },
      {
        number: 4,
        repository: 'acme/gamma',
        status: 'skipped',
        detail: 'GitHub does not allow auto-merge in state DIRTY/CONFLICTING.',
      },
      {
        number: 5,
        repository: 'acme/delta',
        status: 'skipped',
        detail: 'Unsupported repository merge method: FAST_FORWARD.',
      },
    ])
  })

  test('enables auto-merge and handles mutation errors, null result, and unconfirmed state', async () => {
    const edges = [
      {
        cursor: 'c1',
        node: makePrNode({
          id: 'PR_1',
          number: 11,
          viewerDefaultMergeMethod: 'MERGE',
        }),
      },
      {
        cursor: 'c2',
        node: makePrNode({
          id: 'PR_2',
          number: 12,
          viewerDefaultMergeMethod: 'REBASE',
        }),
      },
      {
        cursor: 'c3',
        node: makePrNode({
          id: 'PR_3',
          number: 13,
        }),
      },
      {
        cursor: 'c4',
        node: makePrNode({
          id: 'PR_4',
          number: 14,
        }),
      },
      {
        cursor: 'c5',
        node: makePrNode({
          id: 'PR_5',
          number: 15,
        }),
      },
      {
        cursor: 'c6',
        node: makePrNode({
          id: 'PR_6',
          number: 16,
        }),
      },
    ]

    const mutationResponses: Record<string, () => unknown> = {
      PR_1: () => ({
        data: {
          enablePullRequestAutoMerge: {
            pullRequest: {
              number: 11,
              autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' },
            },
          },
        },
      }),
      PR_2: () => {
        throw new Error('mutation timed out')
      },
      PR_3: () => {
        throw 'string error'
      },
      PR_4: () => null,
      PR_5: () => ({
        errors: [{ message: 'Protected branch' }, {}],
      }),
      PR_6: () => ({
        data: {
          enablePullRequestAutoMerge: {
            pullRequest: {
              number: 16,
              autoMergeRequest: null,
            },
          },
        },
      }),
    }

    const results = await enableAuthoredAutoMerge(
      'acme',
      async (_query, variables) => {
        if ('query' in variables) {
          return makeSearchResponse(edges)
        }
        const id = String(variables['id'])
        return mutationResponses[id]?.()
      },
    )

    assert.deepEqual(results, [
      {
        number: 11,
        repository: 'acme/repo',
        status: 'enabled',
        detail: 'Auto-merge enabled.',
      },
      {
        number: 12,
        repository: 'acme/repo',
        status: 'failed',
        detail: 'mutation timed out',
      },
      {
        number: 13,
        repository: 'acme/repo',
        status: 'failed',
        detail: 'GitHub mutation failed.',
      },
      {
        number: 14,
        repository: 'acme/repo',
        status: 'failed',
        detail: 'GitHub returned no mutation result.',
      },
      {
        number: 15,
        repository: 'acme/repo',
        status: 'failed',
        detail: 'Protected branch; Unknown GraphQL error',
      },
      {
        number: 16,
        repository: 'acme/repo',
        status: 'failed',
        detail: 'acme/repo#16: GitHub did not confirm auto-merge.',
      },
    ])
  })

  test('paginates search results and fails if hasNextPage has no cursor', async () => {
    const cursorsSeen: Array<string | null> = []
    const results = await enableAuthoredAutoMerge(
      'acme',
      async (_query, variables) => {
        if ('query' in variables) {
          const cursor = variables['cursor'] as string | null
          cursorsSeen.push(cursor)
          if (cursor === null) {
            return makeSearchResponse(
              [
                {
                  cursor: 'p1',
                  node: makePrNode({ id: 'PR_P1', number: 21 }),
                },
              ],
              { hasNextPage: true, endCursor: 'cursor-2' },
            )
          }
          return makeSearchResponse(
            [
              {
                cursor: 'p2',
                node: makePrNode({ id: 'PR_P2', number: 22 }),
              },
            ],
            { hasNextPage: true, endCursor: null },
          )
        }
        return {
          data: {
            enablePullRequestAutoMerge: {
              pullRequest: {
                autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' },
              },
            },
          },
        }
      },
    )

    assert.deepEqual(cursorsSeen, [null, 'cursor-2'])
    assert.deepEqual(results, [
      {
        number: 21,
        repository: 'acme/repo',
        status: 'enabled',
        detail: 'Auto-merge enabled.',
      },
      {
        number: 22,
        repository: 'acme/repo',
        status: 'enabled',
        detail: 'Auto-merge enabled.',
      },
      {
        number: 0,
        repository: 'acme',
        status: 'failed',
        detail: 'GitHub returned a next page without a cursor.',
      },
    ])
  })
})
