import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after, beforeEach } from 'node:test'

interface HttpJsonCall {
  options: Record<string, unknown> | undefined
  url: string
}

interface UpdateBranchRefCall {
  apiUrl?: string | undefined
  branch: string
  force?: boolean | undefined
  repo: string
  sha: string
  token: string
}

interface MockState {
  httpJsonCalls: HttpJsonCall[]
  httpJsonImpl: (
    url: string,
    options?: Record<string, unknown> | undefined,
  ) => Promise<unknown>
  updateBranchRefCalls: UpdateBranchRefCall[]
  updateBranchRefImpl: (config: UpdateBranchRefCall) => Promise<void>
}

const STATE_SYMBOL = Symbol.for('vowen.test.commitViaGithubApi.state')
const globals = globalThis as Record<symbol, unknown>

const state: MockState = {
  httpJsonCalls: [],
  httpJsonImpl: async () => ({}),
  updateBranchRefCalls: [],
  updateBranchRefImpl: async () => undefined,
}
globals[STATE_SYMBOL] = state

const httpRequestMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.commitViaGithubApi.state')
export async function httpJson(url, options) {
  globalThis[sym].httpJsonCalls.push({ url, options })
  return await globalThis[sym].httpJsonImpl(url, options)
}
`)}`

const gitRefsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.commitViaGithubApi.state')
export async function updateBranchRef(config) {
  globalThis[sym].updateBranchRefCalls.push(config)
  return await globalThis[sym].updateBranchRefImpl(config)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/lib/commit-via-github-api.mts',
      )
    ) {
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: httpRequestMockUrl }
      }
      if (specifier === './github-git-refs.mts') {
        return { shortCircuit: true, url: gitRefsMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
})

const { commitViaGithubApi, createSignedGithubApiCommit } =
  await import('../../../../.vowen/scripts/lib/commit-via-github-api.mts')

beforeEach(() => {
  state.httpJsonCalls.length = 0
  state.httpJsonImpl = async () => ({})
  state.updateBranchRefCalls.length = 0
  state.updateBranchRefImpl = async () => undefined
})

test('createSignedGithubApiCommit posts verified commit with default apiUrl and parentSha', async () => {
  const treeSha = 'a'.repeat(40)
  const parentSha = 'b'.repeat(40)
  const commitSha = 'c'.repeat(40)

  state.httpJsonImpl = async () => ({
    parents: [{ sha: parentSha }],
    sha: commitSha,
    tree: { sha: treeSha },
    verification: { verified: true },
  })

  const actual = await createSignedGithubApiCommit({
    message: 'chore: bump',
    parentSha,
    repo: 'owner/repo',
    token: 'tok-123',
    treeSha,
  })

  assert.equal(actual, commitSha)
  assert.equal(state.httpJsonCalls.length, 1)
  const call = state.httpJsonCalls[0]!
  assert.equal(call.url, 'https://api.github.com/repos/owner/repo/git/commits')
  assert.equal(call.options?.['method'], 'POST')
  assert.equal(call.options?.['timeout'], 30_000)
  assert.deepEqual(call.options?.['headers'], {
    accept: 'application/vnd.github+json',
    authorization: 'Bearer tok-123',
    'content-type': 'application/json',
    'x-github-api-version': '2022-11-28',
  })
  assert.deepEqual(JSON.parse(call.options?.['body'] as string), {
    message: 'chore: bump',
    parents: [parentSha],
    tree: treeSha,
  })
})

test('createSignedGithubApiCommit supports custom apiUrl and root commit without parentSha', async () => {
  const treeSha = 'd'.repeat(40)
  const commitSha = 'e'.repeat(40)

  state.httpJsonImpl = async () => ({
    parents: [],
    sha: commitSha,
    tree: { sha: treeSha },
    verification: { verified: true },
  })

  const actual = await createSignedGithubApiCommit({
    apiUrl: 'https://ghe.example.test/api/v3',
    message: 'init',
    repo: 'org/app',
    token: 'tok-ghe',
    treeSha,
  })

  assert.equal(actual, commitSha)
  const call = state.httpJsonCalls[0]!
  assert.equal(
    call.url,
    'https://ghe.example.test/api/v3/repos/org/app/git/commits',
  )
  assert.deepEqual(JSON.parse(call.options?.['body'] as string), {
    message: 'init',
    parents: [],
    tree: treeSha,
  })
})

test('createSignedGithubApiCommit rejects unverified, mismatched tree/parents, or invalid sha', async () => {
  const treeSha = '1'.repeat(40)
  const parentSha = '2'.repeat(40)
  const baseConfig = {
    message: 'msg',
    parentSha,
    repo: 'owner/repo',
    token: 'tok',
    treeSha,
  }

  // Missing verification
  state.httpJsonImpl = async () => ({
    parents: [{ sha: parentSha }],
    sha: '3'.repeat(40),
    tree: { sha: treeSha },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /did not verify the commit signature/u,
  )

  // verification.verified === false
  state.httpJsonImpl = async () => ({
    parents: [{ sha: parentSha }],
    sha: '3'.repeat(40),
    tree: { sha: treeSha },
    verification: { verified: false },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /did not verify the commit signature/u,
  )

  // Missing tree
  state.httpJsonImpl = async () => ({
    parents: [{ sha: parentSha }],
    sha: '3'.repeat(40),
    verification: { verified: true },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /commit for a different tree/u,
  )

  // Mismatched tree SHA
  state.httpJsonImpl = async () => ({
    parents: [{ sha: parentSha }],
    sha: '3'.repeat(40),
    tree: { sha: '9'.repeat(40) },
    verification: { verified: true },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /commit for a different tree/u,
  )

  // Non-array parents
  state.httpJsonImpl = async () => ({
    parents: null,
    sha: '3'.repeat(40),
    tree: { sha: treeSha },
    verification: { verified: true },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /commit with different parents/u,
  )

  // Wrong parent count
  state.httpJsonImpl = async () => ({
    parents: [],
    sha: '3'.repeat(40),
    tree: { sha: treeSha },
    verification: { verified: true },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /commit with different parents/u,
  )

  // Wrong parent SHA
  state.httpJsonImpl = async () => ({
    parents: [{ sha: '8'.repeat(40) }],
    sha: '3'.repeat(40),
    tree: { sha: treeSha },
    verification: { verified: true },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /commit with different parents/u,
  )

  // Empty SHA
  state.httpJsonImpl = async () => ({
    parents: [{ sha: parentSha }],
    sha: '',
    tree: { sha: treeSha },
    verification: { verified: true },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /invalid commit SHA/u,
  )

  // Non-string SHA
  state.httpJsonImpl = async () => ({
    parents: [{ sha: parentSha }],
    sha: 123,
    tree: { sha: treeSha },
    verification: { verified: true },
  })
  await assert.rejects(
    () => createSignedGithubApiCommit(baseConfig),
    /invalid commit SHA/u,
  )
})

test('commitViaGithubApi creates blobs, entries, tree, signed commit, and advances branch', async () => {
  const baseTreeSha = '0'.repeat(40)
  const expectedTreeSha = 'a'.repeat(40)
  const parentSha = 'b'.repeat(40)
  const commitSha = 'c'.repeat(40)
  const subSha = 'd'.repeat(40)
  let blobIndex = 0

  state.httpJsonImpl = async url => {
    if (url.endsWith('/git/blobs')) {
      blobIndex += 1
      return { sha: `blob-${blobIndex}` }
    }
    if (url.endsWith('/git/trees')) {
      return { sha: expectedTreeSha }
    }
    if (url.endsWith('/git/commits')) {
      return {
        parents: [{ sha: parentSha }],
        sha: commitSha,
        tree: { sha: expectedTreeSha },
        verification: { verified: true },
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const actual = await commitViaGithubApi({
    apiUrl: 'https://ghe.example.test',
    baseTreeSha,
    branch: 'main',
    entries: [
      {
        content: new Uint8Array([1, 2, 3]),
        mode: '100755',
        path: 'bin/run.sh',
        type: 'blob',
      },
      {
        content: null,
        mode: '100644',
        path: 'old.txt',
        type: 'blob',
      },
      {
        mode: '160000',
        path: 'vendor/sub',
        sha: subSha,
        type: 'commit',
      },
    ],
    expectedTreeSha,
    files: [{ content: '{"name":"vowen"}\n', path: 'package.json' }],
    message: 'release: v1.0.0',
    parentSha,
    repo: 'owner/repo',
    token: 'tok-xyz',
  })

  assert.equal(actual, commitSha)
  assert.equal(state.httpJsonCalls.length, 4)

  const fileBlobBody = JSON.parse(
    state.httpJsonCalls[0]!.options?.['body'] as string,
  ) as { content: string; encoding: string }
  assert.equal(fileBlobBody.encoding, 'base64')
  assert.equal(
    Buffer.from(fileBlobBody.content, 'base64').toString('utf8'),
    '{"name":"vowen"}\n',
  )

  const entryBlobBody = JSON.parse(
    state.httpJsonCalls[1]!.options?.['body'] as string,
  ) as { content: string; encoding: string }
  assert.equal(entryBlobBody.encoding, 'base64')
  assert.deepEqual([...Buffer.from(entryBlobBody.content, 'base64')], [1, 2, 3])

  const treeCall = state.httpJsonCalls[2]!
  assert.equal(
    treeCall.url,
    'https://ghe.example.test/repos/owner/repo/git/trees',
  )
  assert.deepEqual(JSON.parse(treeCall.options?.['body'] as string), {
    base_tree: baseTreeSha,
    tree: [
      { mode: '100644', path: 'package.json', sha: 'blob-1', type: 'blob' },
      { mode: '100755', path: 'bin/run.sh', sha: 'blob-2', type: 'blob' },
      { mode: '100644', path: 'old.txt', sha: null, type: 'blob' },
      { mode: '160000', path: 'vendor/sub', sha: subSha, type: 'commit' },
    ],
  })

  assert.deepEqual(state.updateBranchRefCalls, [
    {
      apiUrl: 'https://ghe.example.test',
      branch: 'main',
      repo: 'owner/repo',
      sha: commitSha,
      token: 'tok-xyz',
    },
  ])
})

test('commitViaGithubApi supports default apiUrl, omitted entries/expectedTreeSha, and advanceBranch=false', async () => {
  const baseTreeSha = '0'.repeat(40)
  const treeSha = 'e'.repeat(40)
  const parentSha = 'f'.repeat(40)
  const commitSha = '9'.repeat(40)

  state.httpJsonImpl = async url => {
    if (url.endsWith('/git/trees')) {
      return { sha: treeSha }
    }
    if (url.endsWith('/git/commits')) {
      return {
        parents: [{ sha: parentSha }],
        sha: commitSha,
        tree: { sha: treeSha },
        verification: { verified: true },
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const actual = await commitViaGithubApi({
    advanceBranch: false,
    baseTreeSha,
    branch: 'main',
    files: [],
    message: 'empty commit',
    parentSha,
    repo: 'owner/repo',
    token: 'tok-default',
  })

  assert.equal(actual, commitSha)
  assert.equal(state.httpJsonCalls.length, 2)
  assert.equal(
    state.httpJsonCalls[0]!.url,
    'https://api.github.com/repos/owner/repo/git/trees',
  )
  assert.equal(state.updateBranchRefCalls.length, 0)
})

test('commitViaGithubApi throws when new tree SHA differs from expectedTreeSha', async () => {
  const baseTreeSha = '0'.repeat(40)
  const expectedTreeSha = 'a'.repeat(40)
  const actualTreeSha = 'b'.repeat(40)

  state.httpJsonImpl = async url => {
    if (url.endsWith('/git/trees')) {
      return { sha: actualTreeSha }
    }
    throw new Error(`Should not be called after tree mismatch: ${url}`)
  }

  await assert.rejects(
    () =>
      commitViaGithubApi({
        baseTreeSha,
        branch: 'main',
        expectedTreeSha,
        files: [],
        message: 'mismatch',
        parentSha: 'c'.repeat(40),
        repo: 'owner/repo',
        token: 'tok',
      }),
    /tree differs from the staged tree/u,
  )

  assert.equal(state.httpJsonCalls.length, 1)
  assert.equal(state.updateBranchRefCalls.length, 0)
})
