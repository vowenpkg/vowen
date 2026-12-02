import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test, { describe, it, mock } from 'node:test'

import type { CiFixGithubRuntimeConfig } from '../../../../../../../.vowen/scripts/ci/fix/task/store/transport.mts'

interface MockState {
  fetchHandler: typeof fetch | undefined
  vowenConfig:
    | { location: { path: string }; value: Record<string, unknown> }
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.ciFixStoreTransportMocks')
const VALID_SHA_40 = 'a'.repeat(40)
const VALID_SHA_64 = 'b'.repeat(64)

const mockState: MockState = {
  fetchHandler: undefined,
  vowenConfig: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const globalFetchMock = mock.method(
  globalThis,
  'fetch',
  async (input: string | URL | Request, init?: RequestInit) => {
    if (!mockState.fetchHandler) {
      throw new Error(`Unexpected unmocked fetch call: ${String(input)}`)
    }
    return mockState.fetchHandler(input, init)
  },
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ci-fix-store-transport-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixStoreTransportMocks')]
          export function loadVowenConfig() {
            return state.vowenConfig
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/ci/fix/task/store/transport.mts',
      ) &&
      specifier === '../../../../paths.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:ci-fix-store-transport-paths',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CI_FIX_STORE_BRANCH,
  CI_FIX_STORE_PATH,
  CI_FIX_STORE_POLICY_REVISION,
  createCiFixGithubRuntime,
  createCiFixGithubRuntimeFromEnvironment,
} =
  await import('../../../../../../../.vowen/scripts/ci/fix/task/store/transport.mts')

test.after(() => {
  globalFetchMock.mock.restore()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeConfig(
  overrides: Partial<CiFixGithubRuntimeConfig> = {},
): CiFixGithubRuntimeConfig {
  return {
    appId: 101,
    appToken: 'app-token',
    installationId: 202,
    readToken: 'read-token',
    repository: 'octocat/hello-world',
    expectedAppId: 101,
    expectedInstallationId: 202,
    expectedRepositoryId: 303,
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  const text = body === undefined ? null : JSON.stringify(body)
  return new Response(text, { status })
}

function withProcessEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T,
): T {
  const previous = new Map<string, string | undefined>()
  for (const key of Object.keys(overrides)) {
    previous.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  try {
    return fn()
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

describe('createCiFixGithubRuntime', () => {
  it('validates configuration fields and expected identity', () => {
    const invalidConfigs: unknown[] = [
      null,
      'invalid',
      makeConfig({ repository: 'bad-repo' }),
      makeConfig({ repository: 'owner/repo.git' }),
      makeConfig({ appId: 0 }),
      makeConfig({ installationId: -1 }),
      makeConfig({ expectedAppId: 1.5 }),
      makeConfig({ expectedInstallationId: Number.NaN }),
      makeConfig({ expectedRepositoryId: 0 }),
      makeConfig({ appToken: '' }),
      makeConfig({ readToken: '' }),
    ]
    for (const bad of invalidConfigs) {
      assert.throws(
        () => createCiFixGithubRuntime(bad as CiFixGithubRuntimeConfig),
        {
          name: 'TypeError',
          message: 'CI fix GitHub runtime configuration is invalid',
        },
      )
    }

    assert.throws(() => createCiFixGithubRuntime(makeConfig({ appId: 999 })), {
      message: 'CI fix App identity does not match github.ciFix',
    })
    assert.throws(
      () => createCiFixGithubRuntime(makeConfig({ installationId: 999 })),
      { message: 'CI fix App identity does not match github.ciFix' },
    )
  })

  it('builds storeConfig only for the expected repository ID', () => {
    const runtime = createCiFixGithubRuntime(makeConfig(), {
      fetch: async () => jsonResponse({}),
    })
    assert.equal(runtime.appId, 101)
    assert.equal(runtime.installationId, 202)
    assert.equal(runtime.repository, 'octocat/hello-world')

    assert.throws(() => runtime.storeConfig(999), {
      name: 'TypeError',
      message: 'CI fix store repository ID does not match config',
    })
    assert.deepEqual(runtime.storeConfig(303), {
      branch: CI_FIX_STORE_BRANCH,
      controllerAppId: 101,
      controllerInstallationId: 202,
      path: CI_FIX_STORE_PATH,
      repository: 'octocat/hello-world',
      repositoryId: 303,
    })
  })

  it('enforces allowed read endpoints and handles ok/error responses', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    const runtime = createCiFixGithubRuntime(makeConfig(), {
      fetch: async (input, init) => {
        const url = String(input)
        calls.push({ url, init })
        if (url.endsWith('/actions/runs/9')) {
          return jsonResponse({ error: 'missing' }, 404)
        }
        return jsonResponse({ ok: true, url }, 200)
      },
    })

    await assert.rejects(
      () => runtime.read('/repos/octocat/hello-world/contents/secret'),
      {
        name: 'TypeError',
        message: 'CI fix read endpoint is outside the observation API',
      },
    )
    await assert.rejects(() => runtime.read('/repos/other/repo'), {
      name: 'TypeError',
      message: 'CI fix read endpoint is outside the observation API',
    })
    await assert.rejects(
      () => runtime.read('/repos/octocat/hello-world/actions/runs/9'),
      { message: 'GitHub API returned HTTP 404' },
    )

    const repoData = await runtime.read<{ ok: boolean; url: string }>(
      '/repos/octocat/hello-world',
    )
    const refData = await runtime.read<{ ok: boolean; url: string }>(
      '/repos/octocat/hello-world/git/ref/heads/main',
    )
    assert.equal(repoData.ok, true)
    assert.equal(
      refData.url,
      'https://api.github.com/repos/octocat/hello-world/git/ref/heads/main',
    )
    assert.equal(
      (calls[1]?.init?.headers as Record<string, string> | undefined)?.[
        'Authorization'
      ],
      'Bearer read-token',
    )
  })

  it('memoizes verified identity and rejects mismatched identity responses', async () => {
    let fetchCount = 0
    const runtime = createCiFixGithubRuntime(makeConfig(), {
      fetch: async () => {
        fetchCount += 1
        return jsonResponse({
          id: 303,
          full_name: 'octocat/hello-world',
        })
      },
    })

    const first = await runtime.transport.identity()
    const second = await runtime.transport.identity()
    assert.equal(fetchCount, 1)
    assert.deepEqual(first, {
      appId: 101,
      installationId: 202,
      repository: 'octocat/hello-world',
      repositoryId: 303,
    })
    assert.equal(first, second)

    const badResponses = [
      jsonResponse({ id: 303, full_name: 'octocat/hello-world' }, 500),
      jsonResponse({ id: 303, full_name: 'wrong/repo' }, 200),
      jsonResponse({ id: 999, full_name: 'octocat/hello-world' }, 200),
      jsonResponse(undefined, 200),
      jsonResponse(['not-an-object'], 200),
    ]
    for (const res of badResponses) {
      const failingRuntime = createCiFixGithubRuntime(makeConfig(), {
        fetch: async () => res,
      })
      await assert.rejects(() => failingRuntime.transport.identity(), {
        message: /CI fix store identity failed/,
      })
    }
  })

  it('validates SHAs and initializes the store branch', async () => {
    const calls: Array<{
      url: string
      method: string | undefined
      body: unknown
    }> = []
    const runtime = createCiFixGithubRuntime(makeConfig(), {
      fetch: async (input, init) => {
        const url = String(input)
        calls.push({
          url,
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        if (url.endsWith('/repos/octocat/hello-world')) {
          return jsonResponse({ id: 303, full_name: 'octocat/hello-world' })
        }
        return jsonResponse({ ref: `refs/heads/${CI_FIX_STORE_BRANCH}` }, 201)
      },
    })

    await assert.rejects(() => runtime.transport.initializeBranch('bad-sha'), {
      name: 'TypeError',
      message: 'Invalid default SHA',
    })

    const res40 = await runtime.transport.initializeBranch(VALID_SHA_40)
    const res64 = await runtime.transport.initializeBranch(
      VALID_SHA_64.toUpperCase(),
    )
    assert.equal(res40.status, 201)
    assert.equal(res64.status, 201)
    assert.deepEqual(calls[1], {
      url: 'https://api.github.com/repos/octocat/hello-world/git/refs',
      method: 'POST',
      body: {
        ref: `refs/heads/${CI_FIX_STORE_BRANCH}`,
        sha: VALID_SHA_40,
      },
    })
  })

  it('validates store requests and learns commit SHA from valid ref reads', async () => {
    let refResponse = jsonResponse({ message: 'missing' }, 404)
    const runtime = createCiFixGithubRuntime(makeConfig(), {
      fetch: async input => {
        const url = String(input)
        if (url.endsWith(`/git/ref/heads/${CI_FIX_STORE_BRANCH}`)) {
          return refResponse
        }
        if (url.includes('empty=1')) {
          return jsonResponse(undefined, 204)
        }
        return jsonResponse({ content: 'e30K' }, 200)
      },
    })

    const refEndpoint = `/repos/octocat/hello-world/git/ref/heads/${CI_FIX_STORE_BRANCH}`
    const contentPath = `/repos/octocat/hello-world/contents/${CI_FIX_STORE_PATH}`

    await assert.rejects(
      () =>
        runtime.transport.request({
          method: 'GET',
          endpoint: `${contentPath}?ref=${VALID_SHA_40}`,
        }),
      {
        name: 'TypeError',
        message: 'CI fix store request is outside the fixed branch and path',
      },
    )

    await assert.rejects(
      () =>
        runtime.transport.request({
          method: 'PUT',
          endpoint: contentPath,
          body: { branch: 'main' },
        }),
      {
        name: 'TypeError',
        message: 'CI fix store request is outside the fixed branch and path',
      },
    )

    await assert.rejects(
      () =>
        runtime.transport.request({
          method: 'POST',
          endpoint: refEndpoint,
        }),
      {
        name: 'TypeError',
        message: 'CI fix store request is outside the fixed branch and path',
      },
    )

    // 404 ref response does not learn a commit SHA
    const missingRef = await runtime.transport.request({
      method: 'GET',
      endpoint: refEndpoint,
    })
    assert.equal(missingRef.status, 404)

    // Non-matching ref name does not learn a commit SHA
    refResponse = jsonResponse({
      ref: 'refs/heads/other',
      object: { sha: VALID_SHA_40 },
    })
    await runtime.transport.request({ method: 'GET', endpoint: refEndpoint })
    await assert.rejects(
      () =>
        runtime.transport.request({
          method: 'GET',
          endpoint: `${contentPath}?ref=${VALID_SHA_40}`,
        }),
      { name: 'TypeError' },
    )

    // Matching ref and valid SHA learns the commit SHA
    refResponse = jsonResponse({
      ref: `refs/heads/${CI_FIX_STORE_BRANCH}`,
      object: { sha: VALID_SHA_40 },
    })
    const learnedRef = await runtime.transport.request({
      method: 'GET',
      endpoint: refEndpoint,
    })
    assert.equal(learnedRef.status, 200)

    const byCommit = await runtime.transport.request({
      method: 'GET',
      endpoint: `${contentPath}?ref=${VALID_SHA_40}`,
    })
    assert.equal(byCommit.status, 200)

    const byBranch = await runtime.transport.request({
      method: 'GET',
      endpoint: `${contentPath}?ref=${encodeURIComponent(CI_FIX_STORE_BRANCH)}`,
    })
    assert.equal(byBranch.status, 200)

    const putResult = await runtime.transport.request({
      method: 'PUT',
      endpoint: contentPath,
      body: { branch: CI_FIX_STORE_BRANCH, content: 'e30K' },
    })
    assert.equal(putResult.status, 200)
  })
})

describe('createCiFixGithubRuntimeFromEnvironment', () => {
  const validEnv = {
    GITHUB_REPOSITORY: 'octocat/hello-world',
    CI_FIX_STORE_APP_ID: '101',
    CI_FIX_STORE_TOKEN: 'app-token',
    CI_FIX_STORE_INSTALLATION_ID: '202',
    GITHUB_TOKEN: 'read-token',
  }

  it('rejects missing env vars and absent or invalid github.ciFix config', () => {
    mockState.vowenConfig = {
      location: { path: '/tmp/vowen.json' },
      value: {
        github: {
          ciFix: {
            mode: 'observe',
            repositoryId: 303,
            controllerAppId: 101,
            controllerInstallationId: 202,
          },
        },
      },
    }

    withProcessEnv({ ...validEnv, GITHUB_REPOSITORY: undefined }, () => {
      assert.throws(() => createCiFixGithubRuntimeFromEnvironment(), {
        message: 'CI fix observer requires GITHUB_REPOSITORY',
      })
    })

    mockState.vowenConfig = undefined
    withProcessEnv(validEnv, () => {
      assert.throws(() => createCiFixGithubRuntimeFromEnvironment(), {
        message:
          'CI fix observation is disabled: github.ciFix is absent or invalid',
      })
    })

    mockState.vowenConfig = {
      location: { path: '/tmp/vowen.json' },
      value: {
        github: {
          ciFix: {
            mode: 'disabled',
            repositoryId: 303,
            controllerAppId: 101,
            controllerInstallationId: 202,
          },
        },
      },
    }
    withProcessEnv(validEnv, () => {
      assert.throws(() => createCiFixGithubRuntimeFromEnvironment(), {
        message:
          'CI fix observation is disabled: github.ciFix is absent or invalid',
      })
    })

    mockState.vowenConfig = {
      location: { path: '/tmp/vowen.json' },
      value: {
        github: {
          ciFix: {
            mode: 'observe',
            repositoryId: 0,
            controllerAppId: 101,
            controllerInstallationId: 202,
          },
        },
      },
    }
    withProcessEnv(validEnv, () => {
      assert.throws(() => createCiFixGithubRuntimeFromEnvironment(), {
        message:
          'CI fix observation is disabled: github.ciFix is absent or invalid',
      })
    })

    mockState.vowenConfig = {
      location: { path: '/tmp/vowen.json' },
      value: {
        github: {
          ciFix: {
            mode: 'observe',
            repositoryId: 303,
            controllerAppId: 101,
            controllerInstallationId: 202,
          },
        },
      },
    }
    withProcessEnv({ ...validEnv, CI_FIX_STORE_APP_ID: '0' }, () => {
      assert.throws(() => createCiFixGithubRuntimeFromEnvironment(), {
        message: 'CI fix observer requires valid CI_FIX_STORE_APP_ID',
      })
    })
  })

  it('builds runtime from environment and uses global fetch by default', async t => {
    assert.equal(CI_FIX_STORE_POLICY_REVISION, 'ci-fix-observation-v1')
    mockState.vowenConfig = {
      location: { path: '/tmp/vowen.json' },
      value: {
        github: {
          ciFix: {
            mode: 'observe',
            repositoryId: 303,
            controllerAppId: 101,
            controllerInstallationId: 202,
          },
        },
      },
    }

    mockState.fetchHandler = async (input: string | URL | Request) => {
      if (String(input).endsWith('/repos/octocat/hello-world')) {
        return jsonResponse({ id: 303, full_name: 'octocat/hello-world' })
      }
      return jsonResponse(undefined, 204)
    }
    t.after(() => {
      mockState.fetchHandler = undefined
    })

    const runtime = withProcessEnv(validEnv, () =>
      createCiFixGithubRuntimeFromEnvironment(),
    )
    const identity = await runtime.transport.identity()
    assert.equal(identity.repositoryId, 303)
    const emptyRes = await runtime.transport.request({
      method: 'GET',
      endpoint: `/repos/octocat/hello-world/git/ref/heads/${CI_FIX_STORE_BRANCH}`,
    })
    assert.equal(emptyRes.status, 204)
    assert.equal(emptyRes.data, undefined)
  })
})
