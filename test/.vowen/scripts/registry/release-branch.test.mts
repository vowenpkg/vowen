import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import {
  HttpResponseError,
  type HttpResponse,
} from '../../../../.vowen/scripts/http-request.mts'

interface LogEntry {
  level: 'log' | 'success' | 'warn'
  message: string
}

interface HttpJsonCall {
  options: Record<string, unknown> | undefined
  url: string
}

interface MockState {
  HttpResponseError: typeof HttpResponseError
  createBranchCalls: Array<Record<string, unknown>>
  createBranchHandler: (config: Record<string, unknown>) => Promise<void>
  deleteBranchCalls: Array<Record<string, unknown>>
  deleteBranchHandler: (config: Record<string, unknown>) => Promise<void>
  httpJsonCalls: HttpJsonCall[]
  httpJsonHandler: (
    url: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<unknown>
  logs: LogEntry[]
  updateBranchCalls: Array<Record<string, unknown>>
  updateBranchHandler: (config: Record<string, unknown>) => Promise<void>
}

const MOCK_KEY = Symbol.for('vowen.test.releaseBranchMocks')

const mockState: MockState = {
  HttpResponseError,
  createBranchCalls: [],
  createBranchHandler: async () => {},
  deleteBranchCalls: [],
  deleteBranchHandler: async () => {},
  httpJsonCalls: [],
  httpJsonHandler: async () => [],
  logs: [],
  updateBranchCalls: [],
  updateBranchHandler: async () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-branch-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBranchMocks')]
          export const HttpResponseError = state.HttpResponseError
          export async function httpJson(url, options) {
            state.httpJsonCalls.push({ options, url })
            return await state.httpJsonHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:release-branch-git-refs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBranchMocks')]
          export async function createBranchRef(config) {
            state.createBranchCalls.push(config)
            return await state.createBranchHandler(config)
          }
          export async function deleteBranchRef(config) {
            state.deleteBranchCalls.push(config)
            return await state.deleteBranchHandler(config)
          }
          export async function updateBranchRef(config) {
            state.updateBranchCalls.push(config)
            return await state.updateBranchHandler(config)
          }
        `,
      }
    }
    if (url === 'mock:release-branch-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBranchMocks')]
          export const logger = {
            log(message) {
              state.logs.push({ level: 'log', message })
            },
            success(message) {
              state.logs.push({ level: 'success', message })
            },
            warn(message) {
              state.logs.push({ level: 'warn', message })
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/release-branch.mts')
    ) {
      if (specifier === '../http-request.mts') {
        return {
          shortCircuit: true,
          url: 'mock:release-branch-http-request',
        }
      }
      if (specifier === '../lib/github-git-refs.mts') {
        return {
          shortCircuit: true,
          url: 'mock:release-branch-git-refs',
        }
      }
      if (specifier === './shared.mts') {
        return {
          shortCircuit: true,
          url: 'mock:release-branch-shared',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  discardReleaseBranch,
  openReleaseBranch,
  openReleasePullRequest,
  promoteReleaseBranch,
  releaseBranchName,
  resolveReleaseEnv,
} = await import('../../../../.vowen/scripts/registry/release-branch.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  mockState.createBranchCalls = []
  mockState.createBranchHandler = async () => {}
  mockState.deleteBranchCalls = []
  mockState.deleteBranchHandler = async () => {}
  mockState.httpJsonCalls = []
  mockState.httpJsonHandler = async () => []
  mockState.logs = []
  mockState.updateBranchCalls = []
  mockState.updateBranchHandler = async () => {}
}

function makeHttpResponse(status: number, statusText: string): HttpResponse {
  return {
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: {},
    json: () => ({}),
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: () => '',
  }
}

const sampleEnv = {
  mainBranch: 'main',
  releaseToken: 'rel-token',
  repo: 'acme/vowen',
  token: 'pr-token',
}

test('releaseBranchName formats <channel>-publish-v<version>', () => {
  assert.equal(releaseBranchName('npm', '1.4.3'), 'npm-publish-v1.4.3')
  assert.equal(
    releaseBranchName('cargo', '0.2.0-rc.1'),
    'cargo-publish-v0.2.0-rc.1',
  )
})

test('resolveReleaseEnv resolves all values or throws listing missing env vars', async () => {
  await withEnv(
    {
      GITHUB_REF_NAME: undefined,
      GITHUB_REPOSITORY: undefined,
      PR_APP_TOKEN: undefined,
      RELEASE_APP_TOKEN: undefined,
    },
    () => {
      assert.throws(
        () => resolveReleaseEnv(),
        /missing GITHUB_REPOSITORY, GITHUB_REF_NAME, PR_APP_TOKEN, RELEASE_APP_TOKEN/u,
      )
    },
  )

  await withEnv(
    {
      GITHUB_REF_NAME: 'main',
      GITHUB_REPOSITORY: 'acme/vowen',
      PR_APP_TOKEN: '',
      RELEASE_APP_TOKEN: 'rel-token',
    },
    () => {
      assert.throws(() => resolveReleaseEnv(), /missing PR_APP_TOKEN\./u)
    },
  )

  await withEnv(
    {
      GITHUB_REF_NAME: 'main',
      GITHUB_REPOSITORY: 'acme/vowen',
      PR_APP_TOKEN: 'pr-token',
      RELEASE_APP_TOKEN: 'rel-token',
    },
    () => {
      assert.deepEqual(resolveReleaseEnv(), {
        mainBranch: 'main',
        releaseToken: 'rel-token',
        repo: 'acme/vowen',
        token: 'pr-token',
      })
    },
  )
})

test('openReleaseBranch creates branch directly, force-resets on 422, and rethrows other errors', async () => {
  resetMockState()
  const branch = await openReleaseBranch({
    channel: 'npm',
    env: sampleEnv,
    parentSha: '1234567890abcdef',
    version: '1.2.3',
  })

  assert.deepEqual(branch, {
    branch: 'npm-publish-v1.2.3',
    env: sampleEnv,
    version: '1.2.3',
  })
  assert.deepEqual(mockState.createBranchCalls, [
    {
      branch: 'npm-publish-v1.2.3',
      repo: 'acme/vowen',
      sha: '1234567890abcdef',
      token: 'pr-token',
    },
  ])
  assert.equal(mockState.updateBranchCalls.length, 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: '[release-branch] opened npm-publish-v1.2.3 at 1234567.',
    },
  ])

  // 422 triggers force updateBranchRef.
  resetMockState()
  mockState.createBranchHandler = async () => {
    throw new HttpResponseError(makeHttpResponse(422, 'Unprocessable Entity'))
  }
  const resetBranch = await openReleaseBranch({
    channel: 'cargo',
    env: sampleEnv,
    parentSha: 'abcdef1234567890',
    version: '2.0.0',
  })
  assert.equal(resetBranch.branch, 'cargo-publish-v2.0.0')
  assert.deepEqual(mockState.updateBranchCalls, [
    {
      branch: 'cargo-publish-v2.0.0',
      force: true,
      repo: 'acme/vowen',
      sha: 'abcdef1234567890',
      token: 'pr-token',
    },
  ])

  // Non-422 HttpResponseError rethrows without calling updateBranchRef.
  resetMockState()
  const serverErr = new HttpResponseError(makeHttpResponse(500, 'Server Error'))
  mockState.createBranchHandler = async () => {
    throw serverErr
  }
  await assert.rejects(
    () =>
      openReleaseBranch({
        channel: 'npm',
        env: sampleEnv,
        parentSha: 'abcdef1',
        version: '2.0.1',
      }),
    err => err === serverErr,
  )
  assert.equal(mockState.updateBranchCalls.length, 0)

  // Non-HttpResponseError rethrows as well.
  resetMockState()
  const plainErr = new Error('socket hang up')
  mockState.createBranchHandler = async () => {
    throw plainErr
  }
  await assert.rejects(
    () =>
      openReleaseBranch({
        channel: 'npm',
        env: sampleEnv,
        parentSha: 'abcdef1',
        version: '2.0.2',
      }),
    err => err === plainErr,
  )
})

test('promoteReleaseBranch fast-forwards mainBranch and warns (not throws) if branch deletion fails', async () => {
  resetMockState()
  const releaseBranch = {
    branch: 'cargo-publish-v1.0.0',
    env: sampleEnv,
    version: '1.0.0',
  }

  await promoteReleaseBranch(releaseBranch, 'fedcba9876543210')
  assert.deepEqual(mockState.updateBranchCalls, [
    {
      branch: 'main',
      repo: 'acme/vowen',
      sha: 'fedcba9876543210',
      token: 'rel-token',
    },
  ])
  assert.deepEqual(mockState.deleteBranchCalls, [
    {
      branch: 'cargo-publish-v1.0.0',
      repo: 'acme/vowen',
      token: 'pr-token',
    },
  ])
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message:
        '[release-branch] fast-forwarded main to fedcba9 ("chore: bump version to 1.0.0") via the release App.',
    },
  ])

  // Deletion failure warns rather than throwing.
  resetMockState()
  mockState.deleteBranchHandler = async () => {
    throw new Error('branch locked')
  }
  await promoteReleaseBranch(releaseBranch, 'fedcba9876543210')
  assert.equal(mockState.logs.length, 2)
  assert.equal(mockState.logs[1]?.level, 'warn')
  assert.match(
    mockState.logs[1]?.message ?? '',
    /removing cargo-publish-v1\.0\.0 failed: branch locked/u,
  )
})

test('openReleasePullRequest validates repo, reuses matching open PR, rejects mismatched PR, and creates new PR', async () => {
  // Invalid repo owner.
  resetMockState()
  await assert.rejects(
    () =>
      openReleasePullRequest(
        {
          branch: 'npm-publish-v1.0.0',
          env: { ...sampleEnv, repo: '/missing-owner' },
          version: '1.0.0',
        },
        'sha-1',
      ),
    /invalid repository identity: \/missing-owner/u,
  )

  const releaseBranch = {
    branch: 'npm-publish-v1.0.0',
    env: sampleEnv,
    version: '1.0.0',
  }

  // Reuses matching open PR (default GITHUB_API_URL).
  resetMockState()
  mockState.httpJsonHandler = async () => [
    {
      head: { sha: 'sha-1' },
      html_url: 'https://github.com/acme/vowen/pull/42',
    },
  ]
  const reusedUrl = await withEnv({ GITHUB_API_URL: undefined }, () =>
    openReleasePullRequest(releaseBranch, 'sha-1'),
  )
  assert.equal(reusedUrl, 'https://github.com/acme/vowen/pull/42')
  assert.equal(mockState.httpJsonCalls.length, 1)
  assert.equal(
    mockState.httpJsonCalls[0]?.url,
    'https://api.github.com/repos/acme/vowen/pulls?base=main&head=acme%3Anpm-publish-v1.0.0&state=open',
  )
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message:
        '[release-branch] using release PR https://github.com/acme/vowen/pull/42.',
    },
  ])

  // Existing open PR with mismatched head SHA throws.
  resetMockState()
  mockState.httpJsonHandler = async () => [
    {
      head: { sha: 'other-sha' },
      html_url: 'https://github.com/acme/vowen/pull/41',
    },
  ]
  await withEnv({ GITHUB_API_URL: 'https://ghe.example.com/api/v3' }, () =>
    assert.rejects(
      () => openReleasePullRequest(releaseBranch, 'sha-1'),
      /an open PR already uses npm-publish-v1\.0\.0, but its head does not match sha-1/u,
    ),
  )

  // No open PR -> creates a new PR via POST using custom GITHUB_API_URL.
  resetMockState()
  mockState.httpJsonHandler = async (_url, options) => {
    if (options?.method === 'GET') {
      return []
    }
    return {
      head: { sha: 'sha-1' },
      html_url: 'https://ghe.example.com/acme/vowen/pull/99',
    }
  }
  const createdUrl = await withEnv(
    { GITHUB_API_URL: 'https://ghe.example.com/api/v3' },
    () => openReleasePullRequest(releaseBranch, 'sha-1'),
  )
  assert.equal(createdUrl, 'https://ghe.example.com/acme/vowen/pull/99')
  assert.equal(mockState.httpJsonCalls.length, 2)
  assert.equal(
    mockState.httpJsonCalls[1]?.url,
    'https://ghe.example.com/api/v3/repos/acme/vowen/pulls',
  )
  assert.equal(mockState.httpJsonCalls[1]?.options?.method, 'POST')
  const postBody = JSON.parse(
    mockState.httpJsonCalls[1]?.options?.body as string,
  ) as Record<string, unknown>
  assert.equal(postBody.base, 'main')
  assert.equal(postBody.head, 'npm-publish-v1.0.0')
  assert.equal(postBody.title, 'chore: bump version to 1.0.0')
  assert.match(postBody.body as string, /resume-publish set to true/u)
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message:
        '[release-branch] opened release PR https://ghe.example.com/acme/vowen/pull/99.',
    },
  ])
})

test('discardReleaseBranch deletes the branch and logs a warning', async () => {
  resetMockState()
  await discardReleaseBranch({
    branch: 'npm-publish-v1.2.3',
    env: sampleEnv,
    version: '1.2.3',
  })

  assert.deepEqual(mockState.deleteBranchCalls, [
    {
      branch: 'npm-publish-v1.2.3',
      repo: 'acme/vowen',
      token: 'pr-token',
    },
  ])
  assert.deepEqual(mockState.logs, [
    {
      level: 'warn',
      message:
        '[release-branch] publish failed — removed npm-publish-v1.2.3; main untouched.',
    },
  ])
})
