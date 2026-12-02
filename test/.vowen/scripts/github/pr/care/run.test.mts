import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach, describe } from 'node:test'

interface MockComment {
  author: string
  body: string
  id: number
  nodeId: string
  surface: string
}

interface MockState {
  checksVerdictResult: {
    failing: string[]
    pending: string[]
    settled: boolean
  }
  clearBotCapabilitiesCalls: number
  collectBotFeedback: (
    repo: string,
    pr: number,
  ) => Promise<{ comments: MockComment[] }>
  commandStackMerge: (
    repo: string,
    pr: number,
    flags: Map<string, string>,
  ) => Promise<number>
  commandStackMergePlan: (repo: string, pr: number) => Promise<number>
  commandStackMergeStatus: (
    repo: string,
    pr: number,
    flags: Map<string, string>,
  ) => Promise<number>
  discoverCursorCapability: (
    repo: string,
    identity: { host: string; principal: string; repositoryId: number },
    pr: number,
    options: { refresh: boolean },
  ) => Promise<{
    authorization: string
    automatic: boolean
    evidence: string[]
    state: string
    trigger?: string
  }>
  enableAuthoredAutoMerge: (
    org: string,
    runner: unknown,
  ) => Promise<
    Array<{
      detail: string
      number: number
      repository: string
      status: string
    }>
  >
  fetchTrackingSha: (checkout: string, branch: string) => Promise<string>
  ghCalls: Array<readonly string[]>
  ghHandler: (
    args: readonly string[],
  ) => Promise<{ exitCode: number; stdout: string }>
  ghRestCalls: Array<{ endpoint: string; jq: string }>
  ghRestJson: (endpoint: string, jq: string) => Promise<unknown>
  gitCalls: Array<{ args: readonly string[]; cwd: string }>
  gitHandler: (
    cwd: string,
    args: readonly string[],
  ) => Promise<{ exitCode: number; stdout: string }>
  isSecurityAlertBot: (author: string) => boolean
  isStagingDuplicate: (author: string, logins: readonly string[]) => boolean
  listReviewThreads: (
    prNodeId: string,
  ) => Promise<
    Array<{ firstCommentId: number; isResolved: boolean; threadId: string }>
  >
  logs: { fail: string[]; info: string[] }
  minimizeCommentCalls: Array<{ classifier: string; nodeId: string }>
  minimizeCommentResult: (
    nodeId: string,
    classifier: string,
  ) => Promise<boolean>
  parseChecksOutputCalls: string[]
  pollChecks: (input: { pr: number; repo: string }) => Promise<{
    failing: string[]
    pending: string[]
    settled: boolean
  }>
  rebaseAndPush: (input: {
    base: string
    branch: string
    checkout: string
    scratchDir: string
  }) => Promise<{ detail: string; outcome: string }>
  releasedWorktrees: string[]
  replyToReviewComment: (
    repo: string,
    pr: number,
    commentId: number,
    body: string,
  ) => Promise<boolean>
  requestCursorReview: (input: Record<string, unknown>) => Promise<{
    headSha: string
    limitation?: string
    state: string
  }>
  resolveReviewThreadCalls: string[]
  resolveReviewThreadResult: boolean
  squashToOne: (input: {
    base: string
    branch: string
    dir: string
    message: string
  }) => Promise<{ detail: string; sha: string }>
  worktreeFor: (checkout: string, branch: string) => Promise<string | undefined>
}

const MOCK_KEY = Symbol.for('vowen.test.prCareRunMocks')

function createDefaultMockState(): MockState {
  return {
    checksVerdictResult: { failing: [], pending: [], settled: true },
    clearBotCapabilitiesCalls: 0,
    collectBotFeedback: async () => ({ comments: [] }),
    commandStackMerge: async () => 0,
    commandStackMergePlan: async () => 0,
    commandStackMergeStatus: async () => 0,
    discoverCursorCapability: async () => ({
      authorization: 'supported',
      automatic: true,
      evidence: ['ok'],
      state: 'supported',
      trigger: '@cursor review',
    }),
    enableAuthoredAutoMerge: async () => [],
    fetchTrackingSha: async () => 'deadbeef',
    ghCalls: [],
    ghHandler: async () => ({ exitCode: 0, stdout: '' }),
    ghRestCalls: [],
    ghRestJson: async () => undefined,
    gitCalls: [],
    gitHandler: async () => ({ exitCode: 0, stdout: '' }),
    isSecurityAlertBot: author => author.includes('security'),
    isStagingDuplicate: (author, logins) =>
      author.endsWith('-staging[bot]') &&
      logins.includes(author.replace('-staging[bot]', '[bot]')),
    listReviewThreads: async () => [],
    logs: { fail: [], info: [] },
    minimizeCommentCalls: [],
    minimizeCommentResult: async () => true,
    parseChecksOutputCalls: [],
    pollChecks: async () => ({ failing: [], pending: [], settled: true }),
    rebaseAndPush: async () => ({ detail: 'clean', outcome: 'rebased' }),
    releasedWorktrees: [],
    replyToReviewComment: async () => true,
    requestCursorReview: async () => ({
      headSha: 'head123',
      state: 'requested',
    }),
    resolveReviewThreadCalls: [],
    resolveReviewThreadResult: true,
    squashToOne: async () => ({ detail: 'squashed', sha: 'newsha' }),
    worktreeFor: async () => undefined,
  }
}

const mockState: MockState = createDefaultMockState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_MODULES: Record<string, string> = {
  'mock:pr-care-run/auto-merge': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function createAutoMergeRunner(gh) {
      return { gh }
    }
    export function enableAuthoredAutoMerge(org, runner) {
      return state.enableAuthoredAutoMerge(org, runner)
    }
  `,
  'mock:pr-care-run/bot-capabilities': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export async function clearBotCapabilities() {
      state.clearBotCapabilitiesCalls += 1
    }
    export function discoverCursorCapability(repo, identity, pr, options) {
      return state.discoverCursorCapability(repo, identity, pr, options)
    }
  `,
  'mock:pr-care-run/bot-requests': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function requestCursorReview(input) {
      return state.requestCursorReview(input)
    }
  `,
  'mock:pr-care-run/bots': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function collectBotFeedback(repo, pr) {
      return state.collectBotFeedback(repo, pr)
    }
    export function isSecurityAlertBot(author) {
      return state.isSecurityAlertBot(author)
    }
    export function isStagingDuplicate(author, logins) {
      return state.isStagingDuplicate(author, logins)
    }
    export function listReviewThreads(prNodeId) {
      return state.listReviewThreads(prNodeId)
    }
    export async function minimizeComment(nodeId, classifier) {
      state.minimizeCommentCalls.push({ nodeId, classifier })
      return state.minimizeCommentResult(nodeId, classifier)
    }
    export function replyToReviewComment(repo, pr, commentId, body) {
      return state.replyToReviewComment(repo, pr, commentId, body)
    }
    export async function resolveReviewThread(threadId) {
      state.resolveReviewThreadCalls.push(threadId)
      return state.resolveReviewThreadResult
    }
  `,
  'mock:pr-care-run/branch': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function fetchTrackingSha(checkout, branch) {
      return state.fetchTrackingSha(checkout, branch)
    }
    export function leaseFlag(branch, sha) {
      return '--force-with-lease=' + branch + ':' + sha
    }
    export function rebaseAndPush(input) {
      return state.rebaseAndPush(input)
    }
    export async function runGit(cwd, args) {
      state.gitCalls.push({ cwd, args })
      return state.gitHandler(cwd, args)
    }
    export function squashToOne(input) {
      return state.squashToOne(input)
    }
    export function trackingRefspec(branch) {
      return '+refs/heads/' + branch + ':refs/remotes/origin/' + branch
    }
    export function worktreeFor(checkout, branch) {
      return state.worktreeFor(checkout, branch)
    }
  `,
  'mock:pr-care-run/checks': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function checksVerdict() {
      return state.checksVerdictResult
    }
    export function parseChecksOutput(output) {
      state.parseChecksOutputCalls.push(output)
      return output
    }
    export function pollChecks(input) {
      return state.pollChecks(input)
    }
  `,
  'mock:pr-care-run/gh': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function ghRestJson(endpoint, jq) {
      state.ghRestCalls.push({ endpoint, jq })
      return state.ghRestJson(endpoint, jq)
    }
    export async function runGh(args) {
      state.ghCalls.push(args)
      return state.ghHandler(args)
    }
  `,
  'mock:pr-care-run/is-main-module': `
    export function isMainModule() {
      return false
    }
  `,
  'mock:pr-care-run/main-run': `
    export function runMain() {}
  `,
  'mock:pr-care-run/script-output': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function getScriptArgs() {
      return []
    }
    export function getScriptLogger() {
      return {
        info(msg) { state.logs.info.push(msg) },
        log(msg) { state.logs.info.push(msg) },
        warn(msg) { state.logs.fail.push(msg) },
        error(msg) { state.logs.fail.push(msg) },
        fail(msg) { state.logs.fail.push(msg) },
      }
    }
  `,
  'mock:pr-care-run/stack-merge': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function commandStackMerge(repo, pr, flags) {
      return state.commandStackMerge(repo, pr, flags)
    }
    export function commandStackMergePlan(repo, pr) {
      return state.commandStackMergePlan(repo, pr)
    }
    export function commandStackMergeStatus(repo, pr, flags) {
      return state.commandStackMergeStatus(repo, pr, flags)
    }
  `,
  'mock:pr-care-run/worktree': `
    const state = globalThis[Symbol.for('vowen.test.prCareRunMocks')]
    export function releaseWorktreeReservation(dir) {
      state.releasedWorktrees.push(dir)
    }
    export function worktreePathFor(name) {
      return '/mock-worktrees/' + name
    }
  `,
}

const SPECIFIER_TO_MOCK: Record<string, string> = {
  '../../../git/worktree.mts': 'mock:pr-care-run/worktree',
  '../../../process/is-main-module.mts': 'mock:pr-care-run/is-main-module',
  '../../../process/main/run.mts': 'mock:pr-care-run/main-run',
  '../../../process/script-output.mts': 'mock:pr-care-run/script-output',
  './auto-merge.mts': 'mock:pr-care-run/auto-merge',
  './bot-capabilities.mts': 'mock:pr-care-run/bot-capabilities',
  './bot-requests.mts': 'mock:pr-care-run/bot-requests',
  './bots.mts': 'mock:pr-care-run/bots',
  './branch.mts': 'mock:pr-care-run/branch',
  './checks.mts': 'mock:pr-care-run/checks',
  './gh.mts': 'mock:pr-care-run/gh',
  './stack-merge.mts': 'mock:pr-care-run/stack-merge',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES[url]
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/github/pr/care/run.mts')) {
      const target = SPECIFIER_TO_MOCK[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { parseCliArgs, runPrCare } =
  await import('../../../../../../.vowen/scripts/github/pr/care/run.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('pr/care/run', () => {
  beforeEach(() => {
    Object.assign(mockState, createDefaultMockState())
  })

  test('parseCliArgs handles flags, numbers, subcommands, extra positionals, and PWD fallback', () => {
    const parsed = parseCliArgs([
      'bots',
      '12',
      'extra-ignored',
      '--repo',
      'acme/web',
      '--checkout',
      '/tmp/checkout',
      '34',
      '--refresh',
    ])
    assert.equal(parsed.subcommand, 'bots')
    assert.deepEqual(parsed.numbers, [12, 34])
    assert.equal(parsed.repo, 'acme/web')
    assert.equal(parsed.checkout, '/tmp/checkout')
    assert.equal(parsed.flags.get('refresh'), '')

    const prevPwd = process.env['PWD']
    try {
      process.env['PWD'] = '/mock/pwd'
      const withPwd = parseCliArgs([])
      assert.equal(withPwd.checkout, '/mock/pwd')
      assert.equal(withPwd.repo, '')
      assert.equal(withPwd.subcommand, '')

      delete process.env['PWD']
      const withoutPwd = parseCliArgs([])
      assert.equal(withoutPwd.checkout, '.')
    } finally {
      if (prevPwd === undefined) {
        delete process.env['PWD']
      } else {
        process.env['PWD'] = prevPwd
      }
    }
  })

  test('runPrCare rejects missing --repo (except auto-merge) and unknown subcommands', async () => {
    assert.equal(await runPrCare(['list']), 1)
    assert.match(mockState.logs.fail[0]!, /no --repo/)

    mockState.logs.fail.length = 0
    assert.equal(await runPrCare(['unknown-cmd', '--repo', 'acme/web']), 1)
    assert.match(mockState.logs.fail[0]!, /unknown subcommand/)
  })

  test('list prints open PRs with mergeable state and bot counts, and handles gh errors/bad JSON', async () => {
    mockState.ghHandler = async () => ({
      exitCode: 0,
      stdout: JSON.stringify([
        { headRefName: 'feat/a', number: 10, title: 'First PR' },
        { headRefName: 'feat/b', number: 11, title: 'Second PR' },
      ]),
    })
    mockState.ghRestJson = async endpoint =>
      endpoint.endsWith('/10') ? 'clean' : 'dirty'
    mockState.collectBotFeedback = async (_repo, pr) => ({
      comments:
        pr === 10
          ? [
              {
                author: 'bot',
                body: 'hi',
                id: 1,
                nodeId: 'N1',
                surface: 'issue',
              },
            ]
          : [],
    })

    assert.equal(await runPrCare(['list', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.logs.info, [
      '#10 [clean] bots=1 First PR',
      '#11 [dirty] bots=0 Second PR',
    ])

    mockState.logs.info.length = 0
    mockState.ghHandler = async () => ({ exitCode: 1, stdout: '' })
    assert.equal(await runPrCare(['list', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.logs.info, [])

    mockState.ghHandler = async () => ({ exitCode: 0, stdout: '{invalid-json' })
    assert.equal(await runPrCare(['list', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.logs.info, [])
  })

  test('bots classifies duplicate, human-decision, and triage comments', async () => {
    mockState.collectBotFeedback = async (_repo, pr) => {
      if (pr === 1) {
        return {
          comments: [
            {
              author: 'vowen-security[bot]',
              body: 'sec',
              id: 100,
              nodeId: 'N100',
              surface: 'issue',
            },
            {
              author: 'vowen-security-staging[bot]',
              body: 'dup',
              id: 101,
              nodeId: 'N101',
              surface: 'issue',
            },
          ],
        }
      }
      return {
        comments: [
          {
            author: 'coderabbitai[bot]',
            body: 'nit',
            id: 202,
            nodeId: 'N202',
            surface: 'review',
          },
        ],
      }
    }

    assert.equal(await runPrCare(['bots', '1', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.logs.info, [
      '#1 issue vowen-security[bot] [human-decision] id=100 node=N100',
      '#1 issue vowen-security-staging[bot] [duplicate] id=101 node=N101',
    ])

    mockState.logs.info.length = 0
    assert.equal(await runPrCare(['bots', '1', '2', '--repo', 'acme/web']), 1)
    assert.equal(mockState.logs.info.length, 3)
    assert.match(mockState.logs.info[2]!, /\[triage\]/)
  })

  test('bot-capabilities handles --clear, missing PR, identity failures, and capability states', async () => {
    assert.equal(
      await runPrCare(['bot-capabilities', '--repo', 'acme/web', '--clear']),
      0,
    )
    assert.equal(mockState.clearBotCapabilitiesCalls, 1)
    assert.deepEqual(mockState.logs.info, ['bot capability cache cleared'])

    assert.equal(await runPrCare(['bot-capabilities', '--repo', 'acme/web']), 1)
    assert.match(mockState.logs.fail[0]!, /needs a PR number or --clear/)

    // Identity missing (non-number id or non-string login or non-zero gh)
    mockState.logs.fail.length = 0
    mockState.ghRestJson = async endpoint =>
      endpoint === 'user' ? 'octocat' : 'not-a-number'
    assert.equal(
      await runPrCare(['bot-capabilities', '5', '--repo', 'acme/web']),
      1,
    )
    assert.match(mockState.logs.fail[0]!, /could not resolve GitHub/)

    // Identity invalid JSON URL
    mockState.logs.fail.length = 0
    mockState.ghRestJson = async endpoint =>
      endpoint === 'user' ? 'octocat' : 99
    mockState.ghHandler = async () => ({ exitCode: 0, stdout: '{bad' })
    assert.equal(
      await runPrCare(['bot-capabilities', '5', '--repo', 'acme/web']),
      1,
    )

    // Identity non-zero gh repo view exitCode
    mockState.logs.fail.length = 0
    mockState.ghHandler = async () => ({ exitCode: 1, stdout: '' })
    assert.equal(
      await runPrCare(['bot-capabilities', '5', '--repo', 'acme/web']),
      1,
    )

    // Valid identity + unknown capability with undefined trigger
    mockState.logs.info.length = 0
    mockState.ghHandler = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ url: 'https://github.com/acme/web' }),
    })
    mockState.discoverCursorCapability = async (_repo, _id, _pr, opts) => {
      assert.equal(opts.refresh, true)
      return {
        authorization: 'unknown',
        automatic: false,
        evidence: ['no signal'],
        state: 'unknown',
      }
    }
    assert.equal(
      await runPrCare([
        'bot-capabilities',
        '5',
        '--repo',
        'acme/web',
        '--refresh',
      ]),
      1,
    )
    assert.deepEqual(mockState.logs.info, [
      'Cursor: unknown; authorization=unknown; automatic=false; trigger=none',
      'evidence: no signal',
    ])

    // Supported capability returns 0
    mockState.logs.info.length = 0
    mockState.discoverCursorCapability = async () => ({
      authorization: 'supported',
      automatic: true,
      evidence: ['found'],
      state: 'supported',
      trigger: '@cursor',
    })
    assert.equal(
      await runPrCare(['bot-capabilities', '5', '--repo', 'acme/web']),
      0,
    )
    assert.match(mockState.logs.info[0]!, /trigger=@cursor/)
  })

  test('bot-review covers missing PR, closed/draft PR, missing metadata, dry-run, limitations, and exit codes', async () => {
    assert.equal(await runPrCare(['bot-review', '--repo', 'acme/web']), 1)
    assert.match(mockState.logs.fail[0]!, /needs a PR number/)

    // Closed / missing pull state
    mockState.ghRestJson = async endpoint => {
      if (endpoint === 'repos/acme/web') {
        return 1
      }
      if (endpoint === 'user') {
        return 'octocat'
      }
      return undefined
    }
    mockState.ghHandler = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ url: 'https://github.com/acme/web' }),
    })
    assert.equal(await runPrCare(['bot-review', '7', '--repo', 'acme/web']), 0)
    assert.match(mockState.logs.info[0]!, /is not open/)

    // Draft PR
    mockState.logs.info.length = 0
    mockState.ghRestJson = async endpoint => {
      if (endpoint === 'repos/acme/web') {
        return 1
      }
      if (endpoint === 'user') {
        return 'octocat'
      }
      if (endpoint === 'repos/acme/web/pulls/7') {
        return {
          base: { sha: 'b' },
          draft: true,
          head: { sha: 'h' },
          state: 'open',
        }
      }
      return 'm'
    }
    assert.equal(await runPrCare(['bot-review', '7', '--repo', 'acme/web']), 0)
    assert.match(mockState.logs.info[0]!, /is a draft/)

    // Missing mergeBaseSha (compare returns undefined)
    mockState.logs.fail.length = 0
    mockState.ghRestJson = async endpoint => {
      if (endpoint === 'repos/acme/web') {
        return 1
      }
      if (endpoint === 'user') {
        return 'octocat'
      }
      if (endpoint === 'repos/acme/web/pulls/7') {
        return {
          base: { sha: 'b' },
          draft: false,
          head: { sha: 'h' },
          state: 'open',
        }
      }
      return undefined
    }
    assert.equal(await runPrCare(['bot-review', '7', '--repo', 'acme/web']), 1)
    assert.match(
      mockState.logs.fail[0]!,
      /revision or GitHub identity unavailable/,
    )

    // Open PR with dry-run, unknown receipt, supported capability, and limitation
    mockState.logs.info.length = 0
    mockState.ghRestJson = async endpoint => {
      if (endpoint === 'repos/acme/web') {
        return 1
      }
      if (endpoint === 'user') {
        return 'octocat'
      }
      if (endpoint === 'repos/acme/web/pulls/7') {
        return {
          base: { sha: 'b' },
          draft: false,
          head: { sha: 'h' },
          state: 'open',
        }
      }
      return 'm1'
    }
    mockState.requestCursorReview = async () => ({
      headSha: 'h',
      limitation: 'dry-run mode',
      state: 'unknown',
    })
    assert.equal(
      await runPrCare([
        'bot-review',
        '7',
        '--repo',
        'acme/web',
        '--refresh',
        'true',
        '--dry-run',
      ]),
      1,
    )
    assert.deepEqual(mockState.logs.info, [
      '#7 Cursor review: unknown at h',
      'evidence gap: dry-run mode',
      'dry-run: would post @cursor review',
    ])

    // Failed receipt returns 1
    mockState.logs.info.length = 0
    mockState.requestCursorReview = async () => ({
      headSha: 'h',
      state: 'failed',
    })
    assert.equal(await runPrCare(['bot-review', '7', '--repo', 'acme/web']), 1)

    // Requested receipt returns 0
    mockState.logs.info.length = 0
    mockState.requestCursorReview = async () => ({
      headSha: 'h',
      state: 'requested',
    })
    assert.equal(await runPrCare(['bot-review', '7', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.logs.info, ['#7 Cursor review: requested at h'])
  })

  test('reply validates args, authorship, reads body file, and reports result', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'pr-care-reply-'))
    t.after(() => rmSync(tmpDir, { force: true, recursive: true }))
    const bodyFile = path.join(tmpDir, 'reply.txt')
    writeFileSync(bodyFile, '  Thanks, fixed!  \n', 'utf8')

    assert.equal(await runPrCare(['reply', '12', '--repo', 'acme/web']), 1)
    assert.match(mockState.logs.fail[0]!, /reply needs/)

    mockState.logs.fail.length = 0
    mockState.ghRestJson = async () => undefined
    assert.equal(
      await runPrCare([
        'reply',
        '12',
        '--comment-id',
        '55',
        '--body-file',
        bodyFile,
        '--repo',
        'acme/web',
      ]),
      1,
    )
    assert.match(mockState.logs.fail[0]!, /could not verify PR authorship/)

    // Own PR check (case-insensitive)
    mockState.logs.fail.length = 0
    mockState.ghRestJson = async endpoint =>
      endpoint === 'user' ? 'Alice' : 'alice'
    assert.equal(
      await runPrCare([
        'reply',
        '12',
        '--comment-id',
        '55',
        '--body-file',
        bodyFile,
        '--repo',
        'acme/web',
      ]),
      1,
    )
    assert.match(
      mockState.logs.fail[0]!,
      /own-PR review replies are not posted/,
    )

    // Success and failure from replyToReviewComment
    mockState.ghRestJson = async endpoint =>
      endpoint === 'user' ? 'bob' : 'alice'
    let capturedBody = ''
    mockState.replyToReviewComment = async (_repo, _pr, _cid, body) => {
      capturedBody = body
      return true
    }
    assert.equal(
      await runPrCare([
        'reply',
        '12',
        '--comment-id',
        '55',
        '--body-file',
        bodyFile,
        '--repo',
        'acme/web',
      ]),
      0,
    )
    assert.equal(capturedBody, 'Thanks, fixed!')
    assert.deepEqual(mockState.logs.info, ['replied'])

    mockState.logs.info.length = 0
    mockState.replyToReviewComment = async () => false
    assert.equal(
      await runPrCare([
        'reply',
        '12',
        '--comment-id',
        '55',
        '--body-file',
        bodyFile,
        '--repo',
        'acme/web',
      ]),
      1,
    )
    assert.deepEqual(mockState.logs.info, ['reply failed'])
  })

  test('collapse validates args, resolves threads, minimizes optional review node, and reports failures', async () => {
    assert.equal(await runPrCare(['collapse', '9', '--repo', 'acme/web']), 1)
    assert.match(mockState.logs.fail[0]!, /collapse needs/)

    mockState.logs.fail.length = 0
    mockState.ghRestJson = async () => undefined
    assert.equal(
      await runPrCare([
        'collapse',
        '9',
        '--comment-id',
        '77',
        '--repo',
        'acme/web',
      ]),
      1,
    )
    assert.match(mockState.logs.fail[0]!, /could not resolve the PR node id/)

    // Matching thread + review node -> success
    mockState.ghRestJson = async () => 'PR_NODE_9'
    mockState.listReviewThreads = async () => [
      { firstCommentId: 77, isResolved: true, threadId: 'T_ALREADY' },
      { firstCommentId: 77, isResolved: false, threadId: 'T_OPEN' },
    ]
    assert.equal(
      await runPrCare([
        'collapse',
        '9',
        '--comment-id',
        '77',
        '--review-node',
        'R_NODE_1',
        '--repo',
        'acme/web',
      ]),
      0,
    )
    assert.deepEqual(mockState.resolveReviewThreadCalls, ['T_OPEN'])
    assert.deepEqual(mockState.minimizeCommentCalls, [
      { classifier: 'RESOLVED', nodeId: 'R_NODE_1' },
    ])
    assert.deepEqual(mockState.logs.info, ['collapsed'])

    // No matching thread & no review-node -> still succeeds
    mockState.logs.info.length = 0
    mockState.resolveReviewThreadCalls.length = 0
    mockState.minimizeCommentCalls.length = 0
    mockState.listReviewThreads = async () => []
    assert.equal(
      await runPrCare([
        'collapse',
        '9',
        '--comment-id',
        '77',
        '--repo',
        'acme/web',
      ]),
      0,
    )
    assert.deepEqual(mockState.logs.info, ['collapsed'])

    // Failure in resolveReviewThread or minimizeComment
    mockState.logs.info.length = 0
    mockState.listReviewThreads = async () => [
      { firstCommentId: 77, isResolved: false, threadId: 'T_FAIL' },
    ]
    mockState.resolveReviewThreadResult = false
    mockState.minimizeCommentResult = async () => false
    assert.equal(
      await runPrCare([
        'collapse',
        '9',
        '--comment-id',
        '77',
        '--review-node',
        'R_NODE_2',
        '--repo',
        'acme/web',
      ]),
      1,
    )
    assert.deepEqual(mockState.logs.info, ['collapse incomplete'])
  })

  test('collapse-duplicates minimizes only staging duplicates with nodeId and tracks failures', async () => {
    mockState.collectBotFeedback = async () => ({
      comments: [
        {
          author: 'vowen-security[bot]',
          body: 'primary',
          id: 1,
          nodeId: 'N1',
          surface: 'issue',
        },
        {
          author: 'vowen-security-staging[bot]',
          body: 'no-node',
          id: 2,
          nodeId: '',
          surface: 'issue',
        },
        {
          author: 'vowen-security-staging[bot]',
          body: 'dup1',
          id: 3,
          nodeId: 'N3',
          surface: 'issue',
        },
        {
          author: 'vowen-security-staging[bot]',
          body: 'dup2',
          id: 4,
          nodeId: 'N4',
          surface: 'issue',
        },
      ],
    })
    mockState.minimizeCommentResult = async nodeId => nodeId === 'N3'

    assert.equal(
      await runPrCare(['collapse-duplicates', '15', '--repo', 'acme/web']),
      1,
    )
    assert.deepEqual(mockState.minimizeCommentCalls, [
      { classifier: 'DUPLICATE', nodeId: 'N3' },
      { classifier: 'DUPLICATE', nodeId: 'N4' },
    ])
    assert.deepEqual(mockState.logs.info, [
      '#15 vowen-security-staging[bot] id=3: minimized',
      '#15 vowen-security-staging[bot] id=4: failed',
    ])

    mockState.logs.info.length = 0
    mockState.minimizeCommentResult = async () => true
    assert.equal(
      await runPrCare(['collapse-duplicates', '15', '--repo', 'acme/web']),
      0,
    )
  })

  test('rebase covers defaultBranch variants, open PR discovery, missing head branch, conflicts, and worktree cleanup', async () => {
    // 1. No PR numbers -> listMyOpenPrs, defaultBranch via symbolic-ref, conflict-skipped + missing headBranch
    mockState.gitHandler = async (_cwd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { exitCode: 0, stdout: 'origin/develop\n' }
      }
      return { exitCode: 0, stdout: '' }
    }
    mockState.ghHandler = async () => ({
      exitCode: 0,
      stdout: JSON.stringify([
        { headRefName: 'feat/1', number: 1, title: 'One' },
        { headRefName: 'feat/2', number: 2, title: 'Two' },
      ]),
    })
    mockState.ghRestJson = async endpoint =>
      endpoint.endsWith('/1') ? 'feat/1' : undefined
    mockState.rebaseAndPush = async () => ({
      detail: 'conflict in foo.ts',
      outcome: 'conflict-skipped',
    })

    assert.equal(
      await runPrCare([
        'rebase',
        '--repo',
        'acme/web',
        '--checkout',
        '/mock/co',
      ]),
      1,
    )
    assert.deepEqual(mockState.releasedWorktrees, ['/mock-worktrees/pr-care-1'])
    assert.match(mockState.logs.info[0]!, /#1 feat\/1: conflict-skipped/)
    assert.match(mockState.logs.fail[0]!, /#2: no head branch resolved/)

    // 2. Explicit PR number, defaultBranch falls back to main when symbolic-ref is empty, clean rebase
    mockState.releasedWorktrees.length = 0
    mockState.logs.info.length = 0
    mockState.gitHandler = async (_cwd, args) => {
      if (args[0] === 'symbolic-ref') {
        return { exitCode: 0, stdout: '   \n' }
      }
      if (args[0] === 'show-ref') {
        return { exitCode: 0, stdout: '' }
      }
      return { exitCode: 0, stdout: '' }
    }
    mockState.ghRestJson = async () => 'feat/3'
    mockState.rebaseAndPush = async input => {
      assert.equal(input.base, 'main')
      return { detail: 'up to date', outcome: 'rebased' }
    }
    assert.equal(await runPrCare(['rebase', '3', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.releasedWorktrees, ['/mock-worktrees/pr-care-3'])

    // 3. Explicit --base and defaultBranch master fallback
    mockState.gitHandler = async (_cwd, args) => {
      if (args[0] === 'symbolic-ref' || args[0] === 'show-ref') {
        return { exitCode: 1, stdout: '' }
      }
      return { exitCode: 0, stdout: '' }
    }
    mockState.rebaseAndPush = async input => {
      assert.equal(input.base, 'master')
      return { detail: 'done', outcome: 'rebased' }
    }
    assert.equal(await runPrCare(['rebase', '3', '--repo', 'acme/web']), 0)

    mockState.rebaseAndPush = async input => {
      assert.equal(input.base, 'release')
      return { detail: 'done', outcome: 'rebased' }
    }
    assert.equal(
      await runPrCare([
        'rebase',
        '3',
        '--base',
        'release',
        '--repo',
        'acme/web',
      ]),
      0,
    )
  })

  test('squash covers missing PR, fetch fail, diverged branch, worktree add fail, dirty status, squash fail, and success paths', async () => {
    assert.equal(await runPrCare(['squash', '--repo', 'acme/web']), 1)
    assert.match(mockState.logs.fail[0]!, /squash needs a PR number/)

    // Fetch failure
    mockState.logs.fail.length = 0
    mockState.ghRestJson = async (_ep, jq) =>
      jq === '.head.ref' ? 'feat/sq' : 'Squash Title'
    mockState.gitHandler = async (_cwd, args) => {
      if (args[0] === 'fetch' && args[2] !== 'main') {
        return { exitCode: 1, stdout: '' }
      }
      return { exitCode: 0, stdout: '' }
    }
    assert.equal(
      await runPrCare(['squash', '20', '--base', 'main', '--repo', 'acme/web']),
      1,
    )
    assert.match(mockState.logs.fail[0]!, /PR branch could not be fetched/)
    assert.deepEqual(mockState.releasedWorktrees, [
      '/mock-worktrees/pr-care-squash-20',
    ])

    // Diverged local branch
    mockState.logs.fail.length = 0
    mockState.gitHandler = async (_cwd, args) => {
      if (args[0] === 'rev-parse' && args[1]?.includes('remotes/origin')) {
        return { exitCode: 0, stdout: 'sha-remote\n' }
      }
      if (args[0] === 'rev-parse' && args[1]?.includes('refs/heads')) {
        return { exitCode: 0, stdout: 'sha-local\n' }
      }
      return { exitCode: 0, stdout: '' }
    }
    assert.equal(
      await runPrCare(['squash', '20', '--base', 'main', '--repo', 'acme/web']),
      1,
    )
    assert.match(mockState.logs.fail[0]!, /local PR branch differs from origin/)

    // Worktree add failure
    mockState.logs.fail.length = 0
    mockState.gitHandler = async (_cwd, args) => {
      if (args[0] === 'rev-parse') {
        return { exitCode: 0, stdout: 'same-sha\n' }
      }
      if (args[0] === 'worktree' && args[1] === 'add') {
        return { exitCode: 1, stdout: '' }
      }
      return { exitCode: 0, stdout: '' }
    }
    assert.equal(
      await runPrCare(['squash', '20', '--base', 'main', '--repo', 'acme/web']),
      1,
    )
    assert.match(
      mockState.logs.fail[0]!,
      /could not create a PR branch worktree/,
    )

    // Scratch worktree created, dirty status -> removes scratch worktree in finally
    mockState.logs.fail.length = 0
    mockState.gitCalls.length = 0
    mockState.gitHandler = async (_cwd, args) => {
      if (args[0] === 'rev-parse') {
        return { exitCode: 0, stdout: 'same-sha\n' }
      }
      if (args[0] === 'status') {
        return { exitCode: 0, stdout: ' M dirty.ts\n' }
      }
      return { exitCode: 0, stdout: '' }
    }
    assert.equal(
      await runPrCare(['squash', '20', '--base', 'main', '--repo', 'acme/web']),
      1,
    )
    assert.match(mockState.logs.fail[0]!, /has uncommitted changes/)
    assert.ok(
      mockState.gitCalls.some(
        c => c.args[0] === 'worktree' && c.args[1] === 'remove',
      ),
    )

    // Existing worktree + squash fails (empty sha) + non-string title fallback
    mockState.logs.info.length = 0
    mockState.gitCalls.length = 0
    mockState.ghRestJson = async (_ep, jq) =>
      jq === '.head.ref' ? 'feat/sq' : undefined
    mockState.worktreeFor = async () => '/existing/wt'
    mockState.gitHandler = async () => ({ exitCode: 0, stdout: '' })
    mockState.squashToOne = async input => {
      assert.equal(input.message, 'feat/sq')
      return { detail: 'nothing to squash', sha: '' }
    }
    assert.equal(await runPrCare(['squash', '20', '--repo', 'acme/web']), 1)
    assert.deepEqual(mockState.logs.info, ['#20 feat/sq: nothing to squash'])
    assert.ok(
      !mockState.gitCalls.some(
        c => c.args[0] === 'worktree' && c.args[1] === 'remove',
      ),
    )

    // Success with lease and without lease
    mockState.logs.info.length = 0
    mockState.squashToOne = async () => ({ detail: 'minted', sha: 'abc' })
    mockState.fetchTrackingSha = async () => 'lease123'
    assert.equal(
      await runPrCare(['squash', '20', '--base', 'main', '--repo', 'acme/web']),
      0,
    )
    assert.deepEqual(mockState.logs.info, [
      '#20 feat/sq: minted',
      'push it with: git push --force-with-lease=feat/sq:lease123 origin feat/sq',
    ])

    mockState.logs.info.length = 0
    mockState.fetchTrackingSha = async () => ''
    assert.equal(
      await runPrCare(['squash', '20', '--base', 'main', '--repo', 'acme/web']),
      0,
    )
    assert.equal(
      mockState.logs.info[1],
      'push it with: git push <fresh-lease> origin feat/sq',
    )
  })

  test('checks covers listMyOpenPrs fallback, --wait polling, and failing/green/pending verdicts', async () => {
    mockState.ghHandler = async args => {
      if (args[1] === 'list') {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            { headRefName: 'a', number: 31, title: 'A' },
            { headRefName: 'b', number: 32, title: 'B' },
          ]),
        }
      }
      return { exitCode: 0, stdout: 'check output' }
    }
    mockState.checksVerdictResult = {
      failing: [],
      pending: ['lint'],
      settled: false,
    }
    assert.equal(await runPrCare(['checks', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.logs.info, [
      '#31: pending: lint',
      '#32: pending: lint',
    ])

    mockState.logs.info.length = 0
    mockState.checksVerdictResult = { failing: [], pending: [], settled: true }
    assert.equal(await runPrCare(['checks', '40', '--repo', 'acme/web']), 0)
    assert.deepEqual(mockState.logs.info, ['#40: green'])

    mockState.logs.info.length = 0
    mockState.pollChecks = async () => ({
      failing: ['unit', 'e2e'],
      pending: [],
      settled: true,
    })
    assert.equal(
      await runPrCare(['checks', '40', '--repo', 'acme/web', '--wait']),
      1,
    )
    assert.deepEqual(mockState.logs.info, ['#40: FAILING: unit, e2e'])
  })

  test('merge-plan, merge, and merge-status validate PR number and delegate', async () => {
    assert.equal(await runPrCare(['merge-plan', '--repo', 'acme/web']), 1)
    assert.equal(await runPrCare(['merge', '--repo', 'acme/web']), 1)
    assert.equal(await runPrCare(['merge-status', '--repo', 'acme/web']), 1)
    assert.equal(mockState.logs.fail.length, 3)

    mockState.commandStackMergePlan = async (repo, pr) => {
      assert.equal(repo, 'acme/web')
      assert.equal(pr, 50)
      return 0
    }
    mockState.commandStackMerge = async (repo, pr, flags) => {
      assert.equal(repo, 'acme/web')
      assert.equal(pr, 50)
      assert.equal(flags.get('merge-method'), 'squash')
      return 2
    }
    mockState.commandStackMergeStatus = async (repo, pr, flags) => {
      assert.equal(repo, 'acme/web')
      assert.equal(pr, 50)
      assert.equal(flags.get('uuid'), 'u-1')
      return 0
    }

    assert.equal(await runPrCare(['merge-plan', '50', '--repo', 'acme/web']), 0)
    assert.equal(
      await runPrCare([
        'merge',
        '50',
        '--merge-method',
        'squash',
        '--repo',
        'acme/web',
      ]),
      2,
    )
    assert.equal(
      await runPrCare([
        'merge-status',
        '50',
        '--uuid',
        'u-1',
        '--repo',
        'acme/web',
      ]),
      0,
    )
  })

  test('auto-merge validates --org without requiring --repo and reports enabled/failed results', async () => {
    assert.equal(await runPrCare(['auto-merge']), 1)
    assert.match(mockState.logs.fail[0]!, /auto-merge needs --org/)

    mockState.logs.fail.length = 0
    assert.equal(await runPrCare(['auto-merge', '--org', 'bad org!']), 1)
    assert.match(mockState.logs.fail[0]!, /auto-merge needs --org/)

    mockState.enableAuthoredAutoMerge = async org => {
      assert.equal(org, 'acme-org')
      return [
        {
          detail: 'enabled',
          number: 99,
          repository: 'acme-org/app',
          status: 'enabled',
        },
        {
          detail: 'no permission',
          number: 0,
          repository: 'acme-org/lib',
          status: 'failed',
        },
      ]
    }
    assert.equal(await runPrCare(['auto-merge', '--org', 'acme-org']), 1)
    assert.deepEqual(mockState.logs.info, [
      'acme-org/app#99: enabled - enabled',
      'acme-org/lib: failed - no permission',
    ])

    mockState.logs.info.length = 0
    mockState.enableAuthoredAutoMerge = async () => [
      {
        detail: 'already enabled',
        number: 1,
        repository: 'acme-org/app',
        status: 'skipped',
      },
    ]
    assert.equal(await runPrCare(['auto-merge', '--org', 'acme-org']), 0)
  })
})
