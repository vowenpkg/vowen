import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

interface BotsMockState {
  calls: Array<{ args: readonly string[]; command: string }>
  handler: (
    command: string,
    args: readonly string[],
  ) => Promise<{ code: number; stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.prCareBotsMocks')
const mockState: BotsMockState = {
  calls: [],
  handler: async () => ({ code: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pr-care-bots-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prCareBotsMocks')]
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
      return { shortCircuit: true, url: 'mock:pr-care-bots-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  collectBotFeedback,
  collectBotFeedbackPaginated,
  isBotLogin,
  isSecurityAlertBot,
  isStagingDuplicate,
  listReviewThreads,
  minimizeComment,
  replyToReviewComment,
  resolveReviewThread,
} = await import('../../../../../../.vowen/scripts/github/pr/care/bots.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function cleanupGraphqlTempDir(args: readonly string[]): void {
  const inputIdx = args.indexOf('--input')
  if (inputIdx !== -1 && args[inputIdx + 1]) {
    rmSync(path.dirname(args[inputIdx + 1]!), { force: true, recursive: true })
  }
}

test('isBotLogin, isSecurityAlertBot, and isStagingDuplicate classify logins', () => {
  assert.equal(isBotLogin('coderabbitai[bot]'), true)
  assert.equal(isBotLogin('vowen-security'), true)
  assert.equal(isBotLogin('alice'), false)
  assert.equal(isBotLogin(''), false)

  assert.equal(isSecurityAlertBot('vowen-security[bot]'), true)
  assert.equal(isSecurityAlertBot('vowen-security-staging[bot]'), true)
  assert.equal(isSecurityAlertBot('coderabbitai[bot]'), false)

  assert.equal(
    isStagingDuplicate('coderabbitai[bot]', ['coderabbitai[bot]']),
    false,
  )
  assert.equal(
    isStagingDuplicate('vowen-security-staging[bot]', [
      'vowen-security[bot]',
      'vowen-security-staging[bot]',
    ]),
    true,
  )
  assert.equal(
    isStagingDuplicate('vowen-security-staging[bot]', [
      'vowen-security-staging[bot]',
    ]),
    false,
  )
})

test('collectBotFeedback collects bot comments across all three surfaces and filters non-bots', async () => {
  const feedback = await collectBotFeedback('owner/repo', 12, async args => {
    const endpoint = args[1]
    if (endpoint === 'repos/owner/repo/pulls/12/comments') {
      return {
        exitCode: 0,
        stdout: JSON.stringify([
          null,
          { user: {} },
          { body: 'human', id: 1, node_id: 'N1', user: { login: 'alice' } },
          {
            body: 'fix nit',
            id: 2,
            node_id: 'N2',
            user: { login: 'coderabbitai[bot]' },
          },
        ]),
      }
    }
    if (endpoint === 'repos/owner/repo/pulls/12/reviews') {
      return {
        exitCode: 0,
        stdout: JSON.stringify([{ user: { login: 'cursor[bot]' } }]),
      }
    }
    return {
      exitCode: 1,
      stdout: '',
    }
  })

  assert.deepEqual(feedback, {
    comments: [
      {
        author: 'coderabbitai[bot]',
        body: 'fix nit',
        id: 2,
        nodeId: 'N2',
        surface: 'review-comment',
      },
      {
        author: 'cursor[bot]',
        body: '',
        id: 0,
        nodeId: '',
        surface: 'review',
      },
    ],
    pr: 12,
  })
})

test('collectBotFeedback uses default runGh when gh runner is omitted', async () => {
  mockState.calls.length = 0
  mockState.handler = async (_command, args) => {
    if (args[1] === 'repos/o/r/issues/3/comments') {
      return {
        code: 0,
        stdout: JSON.stringify([
          {
            body: 'summary',
            id: 9,
            node_id: 'IC_9',
            user: { login: 'claude[bot]' },
          },
        ]),
      }
    }
    return { code: 0, stdout: '[]' }
  }

  const feedback = await collectBotFeedback('o/r', 3)
  assert.equal(mockState.calls.length, 3)
  assert.deepEqual(feedback, {
    comments: [
      {
        author: 'claude[bot]',
        body: 'summary',
        id: 9,
        nodeId: 'IC_9',
        surface: 'issue-comment',
      },
    ],
    pr: 3,
  })
})

test('replyToReviewComment posts reply and checks exit code', async () => {
  const seenArgs: Array<readonly string[]> = []
  assert.equal(
    await replyToReviewComment('o/r', 5, 88, 'Addressed in abc', async args => {
      seenArgs.push(args)
      return { exitCode: 0, stdout: '{}' }
    }),
    true,
  )
  assert.deepEqual(seenArgs, [
    [
      'api',
      'repos/o/r/pulls/5/comments/88/replies',
      '-f',
      'body=Addressed in abc',
    ],
  ])

  assert.equal(
    await replyToReviewComment('o/r', 5, 88, 'x', async () => ({
      exitCode: 1,
      stdout: '',
    })),
    false,
  )

  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 0, stdout: '' })
  assert.equal(await replyToReviewComment('o/r', 5, 88, 'default'), true)
  assert.equal(mockState.calls.length, 1)
})

test('listReviewThreads maps GraphQL threads and defaults missing fields', async () => {
  const full = await listReviewThreads('PR_1', async args => {
    cleanupGraphqlTempDir(args)
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        data: {
          node: {
            reviewThreads: {
              nodes: [
                {
                  comments: {
                    nodes: [
                      { author: { login: 'copilot[bot]' }, databaseId: 55 },
                    ],
                  },
                  id: 'RT_1',
                  isResolved: true,
                },
                {
                  comments: { nodes: [] },
                },
              ],
            },
          },
        },
      }),
    }
  })

  assert.deepEqual(full, [
    {
      author: 'copilot[bot]',
      firstCommentId: 55,
      isResolved: true,
      threadId: 'RT_1',
    },
    {
      author: '',
      firstCommentId: 0,
      isResolved: false,
      threadId: '',
    },
  ])

  const empty = await listReviewThreads('PR_2', async args => {
    cleanupGraphqlTempDir(args)
    return { exitCode: 1, stdout: '' }
  })
  assert.deepEqual(empty, [])

  mockState.calls.length = 0
  mockState.handler = async (_command, args) => {
    cleanupGraphqlTempDir(args)
    return {
      code: 0,
      stdout: '{"data":{"node":{"reviewThreads":{"nodes":[]}}}}',
    }
  }
  assert.deepEqual(await listReviewThreads('PR_3'), [])
  assert.equal(mockState.calls.length, 1)
})

test('resolveReviewThread and minimizeComment check mutation booleans', async () => {
  assert.equal(
    await resolveReviewThread('RT_1', async args => {
      cleanupGraphqlTempDir(args)
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          data: { resolveReviewThread: { thread: { isResolved: true } } },
        }),
      }
    }),
    true,
  )
  assert.equal(
    await resolveReviewThread('RT_1', async args => {
      cleanupGraphqlTempDir(args)
      return { exitCode: 1, stdout: '' }
    }),
    false,
  )

  mockState.calls.length = 0
  mockState.handler = async (_command, args) => {
    cleanupGraphqlTempDir(args)
    return {
      code: 0,
      stdout:
        '{"data":{"resolveReviewThread":{"thread":{"isResolved":false}}}}',
    }
  }
  assert.equal(await resolveReviewThread('RT_1'), false)

  assert.equal(
    await minimizeComment('IC_1', 'DUPLICATE', async args => {
      cleanupGraphqlTempDir(args)
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          data: {
            minimizeComment: { minimizedComment: { isMinimized: true } },
          },
        }),
      }
    }),
    true,
  )
  assert.equal(
    await minimizeComment('IC_1', 'OUTDATED', async args => {
      cleanupGraphqlTempDir(args)
      return { exitCode: 0, stdout: '{}' }
    }),
    false,
  )

  mockState.calls.length = 0
  mockState.handler = async (_command, args) => {
    cleanupGraphqlTempDir(args)
    return {
      code: 0,
      stdout:
        '{"data":{"minimizeComment":{"minimizedComment":{"isMinimized":true}}}}',
    }
  }
  assert.equal(await minimizeComment('IC_1', 'RESOLVED'), true)
})

test('collectBotFeedbackPaginated flattens slurped pages and handles failures and invalid JSON', async () => {
  const feedback = await collectBotFeedbackPaginated(
    'owner/repo',
    21,
    async args => {
      assert.equal(args[0], 'api')
      assert.equal(args[1], '--paginate')
      assert.equal(args[2], '--slurp')
      const endpoint = args[3]
      if (endpoint === 'repos/owner/repo/pulls/21/comments?per_page=100') {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            [
              {
                body: 'p1',
                id: 1,
                node_id: 'A',
                user: { login: 'codex[bot]' },
              },
            ],
            {
              body: 'single',
              id: 2,
              node_id: 'B',
              user: { login: 'linear[bot]' },
            },
          ]),
        }
      }
      if (endpoint === 'repos/owner/repo/pulls/21/reviews?per_page=100') {
        return { exitCode: 0, stdout: 'not-valid-json' }
      }
      return { exitCode: 0, stdout: '   ' }
    },
  )

  assert.deepEqual(feedback, {
    comments: [
      {
        author: 'codex[bot]',
        body: 'p1',
        id: 1,
        nodeId: 'A',
        surface: 'review-comment',
      },
      {
        author: 'linear[bot]',
        body: 'single',
        id: 2,
        nodeId: 'B',
        surface: 'review-comment',
      },
    ],
    pr: 21,
  })

  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 1, stdout: '' })
  assert.deepEqual(await collectBotFeedbackPaginated('o/r', 22), {
    comments: [],
    pr: 22,
  })
  assert.equal(mockState.calls.length, 3)
})
