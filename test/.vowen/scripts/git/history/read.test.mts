import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectHistoryEvidence,
  HISTORY_READ_MAX_BUFFER_BYTES,
  type HistoryReadGitConfig,
  type HistoryReadGitResult,
  type HistoryReadGitRunner,
  type RepositoryHistoryContext,
  runHistoryReadGitProcess,
} from '../../../../../.vowen/scripts/git/history/read.mts'

const SHA_1 = '1111111111111111111111111111111111111111'
const SHA_2 = '2222222222222222222222222222222222222222'
const SHA_3 = '3333333333333333333333333333333333333333'
const SHA_64 =
  '4444444444444444444444444444444444444444444444444444444444444444'
const TREE_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const TREE_2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const TREE_3 = 'cccccccccccccccccccccccccccccccccccccccc'
const TAG_OBJ_1 = 'dddddddddddddddddddddddddddddddddddddddd'
const TAG_OBJ_2 = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

function makeContext(
  overrides: Partial<RepositoryHistoryContext> = {},
): RepositoryHistoryContext {
  return {
    repoRoot: '/tmp/fake-repo',
    repository: 'Example-Org/Sample-Repo',
    branch: 'main',
    ...overrides,
  }
}

interface MockResponses {
  checkRefFormatCode?: number
  config?: string
  configCode?: number
  revParseTip?: string[]
  lsRemoteHeads?: string[]
  isShallow?: string
  revList?: string
  lsRemoteTags?: string[]
  fetchCode?: number
  forEachRef?: (namespace: string) => string
  revParseTagCommit?: Record<string, string>
  log?: string
  diffTree?: Record<string, string>
  onCall?: (args: readonly string[], config: HistoryReadGitConfig) => void
}

interface RunnerState {
  tipCalls: number
  headsCalls: number
  tagsCalls: number
}

function handleRevParse(
  args: readonly string[],
  responses: MockResponses,
  state: RunnerState,
): HistoryReadGitResult {
  if (args[1] === '--is-shallow-repository') {
    return { code: 0, stdout: responses.isShallow ?? 'false\n', stderr: '' }
  }
  const target = args[2] ?? ''
  if (target.startsWith('refs/vowen/history/')) {
    const ref = target.replace(/\^\{commit\}$/u, '')
    const name = ref.split('/').at(-1)!
    const resolved =
      responses.revParseTagCommit?.[name] ??
      responses.revParseTagCommit?.[ref] ??
      SHA_1
    return { code: 0, stdout: `${resolved}\n`, stderr: '' }
  }
  const tips = responses.revParseTip ?? [SHA_2, SHA_2]
  const stdout = tips[Math.min(state.tipCalls, tips.length - 1)]!
  state.tipCalls += 1
  return { code: 0, stdout: `${stdout}\n`, stderr: '' }
}

function handleLsRemote(
  args: readonly string[],
  responses: MockResponses,
  state: RunnerState,
): HistoryReadGitResult | undefined {
  if (args[1] === '--heads') {
    const heads = responses.lsRemoteHeads ?? [
      `${SHA_2}\trefs/heads/main\n`,
      `${SHA_2}\trefs/heads/main\n`,
    ]
    const stdout = heads[Math.min(state.headsCalls, heads.length - 1)]!
    state.headsCalls += 1
    return { code: 0, stdout, stderr: '' }
  }
  if (args[1] === '--tags') {
    const listings = responses.lsRemoteTags ?? ['', '']
    const stdout = listings[Math.min(state.tagsCalls, listings.length - 1)]!
    state.tagsCalls += 1
    return { code: 0, stdout, stderr: '' }
  }
  return undefined
}

function makeRunner(responses: MockResponses = {}): {
  runner: HistoryReadGitRunner
  calls: Array<{ args: readonly string[]; config: HistoryReadGitConfig }>
} {
  const calls: Array<{
    args: readonly string[]
    config: HistoryReadGitConfig
  }> = []
  const state: RunnerState = { tipCalls: 0, headsCalls: 0, tagsCalls: 0 }
  const defaultLog = [
    `${SHA_2}\0${TREE_2}\0Alice <alice@example.com>\0feat(core): second\n\0`,
    `\n${SHA_1}\0${TREE_1}\0Alice <alice@example.com>\0feat(core): first\n\0`,
  ].join('')

  const handlers: Record<
    string,
    (args: readonly string[]) => HistoryReadGitResult | undefined
  > = {
    'check-ref-format': () => ({
      code: responses.checkRefFormatCode ?? 0,
      stdout: '',
      stderr: '',
    }),
    config: () => ({
      code: responses.configCode ?? 0,
      stdout: responses.config ?? '',
      stderr: '',
    }),
    'rev-parse': args => handleRevParse(args, responses, state),
    'ls-remote': args => handleLsRemote(args, responses, state),
    fetch: () => ({ code: responses.fetchCode ?? 0, stdout: '', stderr: '' }),
    'for-each-ref': args => {
      const match = /^refs\/vowen\/history\/([^/]+)\/tags$/u.exec(args[2] ?? '')
      return {
        code: 0,
        stdout: responses.forEachRef?.(match?.[1] ?? '') ?? '',
        stderr: '',
      }
    },
    'update-ref': () => ({ code: 0, stdout: '', stderr: '' }),
    'rev-list': () => ({
      code: 0,
      stdout: responses.revList ?? `${SHA_2} ${SHA_1}\n${SHA_1}\n`,
      stderr: '',
    }),
    log: () => ({
      code: 0,
      stdout: Buffer.from(responses.log ?? defaultLog, 'utf8'),
      stderr: '',
    }),
    'diff-tree': args => ({
      code: 0,
      stdout: responses.diffTree?.[args.at(-1)!] ?? 'src/index.ts\0',
      stderr: '',
    }),
  }

  const runner: HistoryReadGitRunner = async (args, config) => {
    calls.push({ args, config })
    responses.onCall?.(args, config)
    const result = handlers[args[0] ?? '']?.(args)
    if (result === undefined) {
      throw new Error(`Unexpected git command: ${args.join(' ')}`)
    }
    return result
  }

  return { runner, calls }
}

test('runHistoryReadGitProcess executes git inside an isolated temp repository', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-read-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  execFileSync('git', ['init', '-q'], { cwd: dir })
  const res = await runHistoryReadGitProcess(['rev-parse', '--git-dir'], {
    cwd: dir,
    maxBuffer: 1024 * 1024,
    timeout: 10_000,
  })
  assert.equal(res.code, 0)
  assert.equal(String(res.stdout).trim(), '.git')
})

test('collectHistoryEvidence validates repository slug, maxBuffer, and branch name', async () => {
  const { runner } = makeRunner()

  for (const repository of [
    'invalid',
    './repo',
    '../repo',
    'owner/.',
    'owner/..',
    'a/b/c',
    'owner/bad$name',
  ]) {
    await assert.rejects(
      collectHistoryEvidence(makeContext({ repository }), { runner }),
      { message: 'Repository history requires a valid owner/name slug.' },
    )
  }

  for (const maxBuffer of [0, -1, 1.5, HISTORY_READ_MAX_BUFFER_BYTES + 1]) {
    await assert.rejects(
      collectHistoryEvidence(makeContext(), { runner, maxBuffer }),
      {
        message: 'Repository history maxBuffer is outside the allowed bound.',
      },
    )
  }

  const badBranch = makeRunner({ checkRefFormatCode: 1 })
  await assert.rejects(
    collectHistoryEvidence(makeContext({ branch: 'bad..branch' }), {
      runner: badBranch.runner,
    }),
    { message: 'Repository history branch name is invalid.' },
  )
})

test('collectHistoryEvidence rejects git command failures and URL rewrites', async () => {
  const failedConfig = makeRunner({ configCode: 2 })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: failedConfig.runner }),
    {
      message:
        'Repository history read failed: git config --null --list --includes returned 2.',
    },
  )

  const rewrittenRemote = makeRunner({
    config: 'url.https://mirror.example/.insteadof\nhttps://github.com/\0',
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: rewrittenRemote.runner }),
    /History remote URL verification failed/u,
  )
})

test('collectHistoryEvidence validates local tip, remote head, and shallow state', async () => {
  const invalidTip = makeRunner({ revParseTip: ['not-a-sha'] })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: invalidTip.runner }),
    { message: 'Local default branch tip is invalid.' },
  )

  const missingRemoteHead = makeRunner({ lsRemoteHeads: [''] })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), {
      runner: missingRemoteHead.runner,
    }),
    { message: 'Remote default branch did not resolve to one commit.' },
  )

  const multipleRemoteHeads = makeRunner({
    lsRemoteHeads: [`${SHA_2}\trefs/heads/main\n${SHA_1}\trefs/heads/main\n`],
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), {
      runner: multipleRemoteHeads.runner,
    }),
    { message: 'Remote default branch did not resolve to one commit.' },
  )

  const invalidRemoteRef = makeRunner({
    lsRemoteHeads: [`${SHA_2}\trefs/heads/other\n`],
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), {
      runner: invalidRemoteRef.runner,
    }),
    { message: 'Remote default branch response is invalid.' },
  )

  const mismatchedTip = makeRunner({
    revParseTip: [SHA_2],
    lsRemoteHeads: [`${SHA_1}\trefs/heads/main\n`],
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: mismatchedTip.runner }),
    { message: 'Local and remote default branch tips do not match.' },
  )

  const shallowRepo = makeRunner({ isShallow: 'true\n' })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: shallowRepo.runner }),
    { message: 'Shallow repository history cannot be rewritten.' },
  )
})

test('collectHistoryEvidence validates commit graph completeness and object IDs', async () => {
  const badGraph = makeRunner({ revList: 'bad-sha\n' })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: badGraph.runner }),
    { message: 'Commit graph output is invalid.' },
  )

  const badParent = makeRunner({ revList: `${SHA_2} bad-parent\n` })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: badParent.runner }),
    { message: 'Commit graph output is invalid.' },
  )

  const incompleteGraph = makeRunner({ revList: `${SHA_2} ${SHA_1}\n` })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: incompleteGraph.runner }),
    { message: 'Commit graph is incomplete.' },
  )
})

test('collectHistoryEvidence validates remote tag listings, fetched tags, and cleanup on failure', async () => {
  const invalidTagListing = makeRunner({
    lsRemoteTags: ['not-a-sha\trefs/tags/v1.0.0\n'],
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), {
      runner: invalidTagListing.runner,
    }),
    { message: 'Remote release tag listing is invalid.' },
  )

  const badPrivateRef = makeRunner({
    lsRemoteTags: [`${SHA_1}\trefs/tags/v1.0.0\n`],
    forEachRef: () => `refs/tags/v1.0.0\0${SHA_1}\n`,
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: badPrivateRef.runner }),
    { message: 'Fetched release tag data is invalid.' },
  )
  assert.ok(
    badPrivateRef.calls.some(
      call => call.args[0] === 'update-ref' && call.args[1] === '-d',
    ),
  )

  const countMismatch = makeRunner({
    lsRemoteTags: [`${SHA_1}\trefs/tags/v1.0.0\n`],
    forEachRef: () => '',
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: countMismatch.runner }),
    { message: 'Fetched release tags do not match the remote listing.' },
  )

  const wrongObjectSha = makeRunner({
    lsRemoteTags: [`${SHA_1}\trefs/tags/v1.0.0\n`],
    forEachRef: ns => `refs/vowen/history/${ns}/tags/v1.0.0\0${SHA_2}\n`,
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: wrongObjectSha.runner }),
    { message: 'Fetched release tag object does not match the remote.' },
  )

  const wrongPeeledCommit = makeRunner({
    lsRemoteTags: [
      `${TAG_OBJ_1}\trefs/tags/v1.0.0\n${SHA_1}\trefs/tags/v1.0.0^{}\n`,
    ],
    forEachRef: ns => `refs/vowen/history/${ns}/tags/v1.0.0\0${TAG_OBJ_1}\n`,
    revParseTagCommit: { 'v1.0.0': SHA_2 },
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), {
      runner: wrongPeeledCommit.runner,
    }),
    { message: 'Release tag does not resolve to its verified commit.' },
  )

  const invalidTagCommit = makeRunner({
    lsRemoteTags: [`${SHA_1}\trefs/tags/v1.0.0\n`],
    forEachRef: ns => `refs/vowen/history/${ns}/tags/v1.0.0\0${SHA_1}\n`,
    revParseTagCommit: { 'v1.0.0': 'not-an-oid' },
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: invalidTagCommit.runner }),
    { message: 'Release tag does not resolve to its verified commit.' },
  )

  const tagsMutated = makeRunner({
    lsRemoteTags: ['', `${SHA_1}\trefs/tags/v1.0.0\n`],
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: tagsMutated.runner }),
    { message: 'Remote tags changed during history collection.' },
  )

  const remoteTipMutated = makeRunner({
    lsRemoteHeads: [
      `${SHA_2}\trefs/heads/main\n`,
      `${SHA_1}\trefs/heads/main\n`,
    ],
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: remoteTipMutated.runner }),
    { message: 'Remote default branch changed during history collection.' },
  )

  const localTipMutated = makeRunner({
    revParseTip: [SHA_2, SHA_1],
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: localTipMutated.runner }),
    { message: 'Local default branch changed during history collection.' },
  )
})

test('collectHistoryEvidence validates commit metadata completeness and format', async () => {
  const invalidShaMeta = makeRunner({
    log: `bad-sha\0${TREE_2}\0Alice <a@b.com>\0msg\0`,
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: invalidShaMeta.runner }),
    { message: 'Commit metadata output is invalid.' },
  )

  const duplicateMeta = makeRunner({
    log: [
      `${SHA_2}\0${TREE_2}\0Alice <a@b.com>\0msg\0`,
      `\n${SHA_2}\0${TREE_1}\0Alice <a@b.com>\0msg\0`,
    ].join(''),
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: duplicateMeta.runner }),
    { message: 'Commit metadata output is invalid.' },
  )

  const shortMeta = makeRunner({
    log: `${SHA_2}\0${TREE_2}\0Alice <a@b.com>\0msg\0`,
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: shortMeta.runner }),
    { message: 'Commit metadata does not cover the complete graph.' },
  )

  const mismatchedMeta = makeRunner({
    log: [
      `${SHA_2}\0${TREE_2}\0Alice <a@b.com>\0msg\0`,
      `\n${SHA_3}\0${TREE_3}\0Alice <a@b.com>\0msg\0`,
    ].join(''),
  })
  await assert.rejects(
    collectHistoryEvidence(makeContext(), { runner: mismatchedMeta.runner }),
    { message: 'Commit metadata is missing a reachable commit.' },
  )
})

test('collectHistoryEvidence returns verified snapshot with tags, merges, SHA-256 support, and cleaned private refs', async () => {
  const tagListing = [
    `${SHA_1}\trefs/tags/backup-tag`,
    `${TAG_OBJ_1}\trefs/tags/v1.0.0`,
    `${SHA_1}\trefs/tags/v1.0.0^{}`,
    `${SHA_2}\trefs/tags/v1.1.0^{}`,
    `${TAG_OBJ_2}\trefs/tags/v1.1.0`,
    `${SHA_64}\trefs/tags/v2.0.0`,
  ].join('\n')

  const { runner, calls } = makeRunner({
    revParseTip: [SHA_3, SHA_3],
    lsRemoteHeads: [
      `${SHA_3}\trefs/heads/main\n`,
      `${SHA_3}\trefs/heads/main\n`,
    ],
    revList: `${SHA_3} ${SHA_2} ${SHA_64}\n${SHA_2} ${SHA_1}\n${SHA_64}\n${SHA_1}\n`,
    lsRemoteTags: [tagListing, tagListing],
    forEachRef: ns =>
      [
        `refs/vowen/history/${ns}/tags/v1.0.0\0${TAG_OBJ_1}`,
        `refs/vowen/history/${ns}/tags/v1.1.0\0${TAG_OBJ_2}`,
        `refs/vowen/history/${ns}/tags/v2.0.0\0${SHA_64}`,
      ].join('\n'),
    revParseTagCommit: {
      'v1.0.0': SHA_1,
      'v1.1.0': SHA_2,
      'v2.0.0': SHA_64,
    },
    log: [
      `${SHA_3}\0${TREE_3}\0Bob <bob@example.com>\0merge\n\0`,
      `\n${SHA_2}\0${TREE_2}\0Alice <alice@example.com>\0feat(core): two\n\0`,
      `\r\n${SHA_64}\0${TREE_1}\0Alice <alice@example.com>\0feat(core): side\n\0`,
      `\n${SHA_1}\0${TREE_1}\0Alice <alice@example.com>\0feat(core): init\n\0`,
    ].join(''),
    diffTree: {
      [SHA_3]: 'a.ts\0b.ts\0',
      [SHA_2]: 'a.ts\0',
      [SHA_64]: 'side.ts\0',
      [SHA_1]: '',
    },
  })

  const snapshot = await collectHistoryEvidence(makeContext(), { runner })

  assert.equal(snapshot.repository, 'example-org/sample-repo')
  assert.equal(
    snapshot.remote,
    'https://github.com/example-org/sample-repo.git',
  )
  assert.equal(snapshot.branch, 'main')
  assert.equal(snapshot.tip, SHA_3)
  assert.equal(snapshot.remoteTip, SHA_3)
  assert.equal(snapshot.shallow, false)
  assert.equal(snapshot.tagsVerified, true)

  assert.deepEqual(snapshot.tags, [
    { ref: 'v1.0.0', objectSha: TAG_OBJ_1, commitSha: SHA_1 },
    { ref: 'v1.1.0', objectSha: TAG_OBJ_2, commitSha: SHA_2 },
    { ref: 'v2.0.0', objectSha: SHA_64, commitSha: SHA_64 },
  ])

  assert.equal(snapshot.commits.length, 4)
  assert.deepEqual(snapshot.commits[0], {
    sha: SHA_3,
    parents: [SHA_2, SHA_64],
    tree: TREE_3,
    author: 'Bob <bob@example.com>',
    message: 'merge\n',
    files: ['a.ts', 'b.ts'],
  })
  assert.deepEqual(snapshot.commits[3]!.files, [])

  const deleteCalls = calls.filter(
    call => call.args[0] === 'update-ref' && call.args[1] === '-d',
  )
  assert.equal(deleteCalls.length, 3)

  const gitEnv = calls.find(call => call.args[0] === 'rev-parse')!.config.env
  assert.equal(gitEnv?.GIT_NO_REPLACE_OBJECTS, '1')
  assert.equal(gitEnv?.GIT_GRAFT_FILE, os.devNull)
})
