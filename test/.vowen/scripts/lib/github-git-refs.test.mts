import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { beforeEach } from 'node:test'

import { HttpResponseError } from '../../../../.vowen/scripts/http-request/response-types.mts'
import type {
  HttpRequestOptions,
  HttpResponse,
} from '../../../../.vowen/scripts/http-request.mts'

interface MockHttpCall {
  kind: 'json' | 'text'
  options: HttpRequestOptions | undefined
  url: string
}

interface MockHttpState {
  calls: MockHttpCall[]
  jsonImpl: (
    url: string,
    options?: HttpRequestOptions | undefined,
  ) => Promise<unknown>
  textImpl: (
    url: string,
    options?: HttpRequestOptions | undefined,
  ) => Promise<string>
}

const STATE_KEY = Symbol.for('vowen.test.githubGitRefs.httpMockState')
const TARGET_PARENT_URL = new URL(
  '../../../../.vowen/scripts/lib/github-git-refs.mts',
  import.meta.url,
).href
const RESPONSE_TYPES_URL = new URL(
  '../../../../.vowen/scripts/http-request/response-types.mts',
  import.meta.url,
).href

const mockState: MockHttpState = {
  calls: [],
  jsonImpl: async () => ({}),
  textImpl: async () => '',
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = mockState

const mockHttpModuleUrl = `data:text/javascript,${encodeURIComponent(`
export { HttpResponseError } from ${JSON.stringify(RESPONSE_TYPES_URL)}
const state = globalThis[Symbol.for('vowen.test.githubGitRefs.httpMockState')]
export async function httpJson(url, options) {
  state.calls.push({ kind: 'json', url, options })
  return await state.jsonImpl(url, options)
}
export async function httpText(url, options) {
  state.calls.push({ kind: 'text', url, options })
  return await state.textImpl(url, options)
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TARGET_PARENT_URL &&
      specifier === '../http-request.mts'
    ) {
      return { shortCircuit: true, url: mockHttpModuleUrl }
    }
    return nextResolve(specifier, context)
  },
})

const { createBranchRef, createTagRef, deleteBranchRef, updateBranchRef } =
  await import('../../../../.vowen/scripts/lib/github-git-refs.mts')

function makeHttpError(
  status: number,
  bodyText: string,
  jsonOverride?: () => unknown,
): HttpResponseError {
  const buf = Buffer.from(bodyText, 'utf8')
  const response: HttpResponse = {
    arrayBuffer: () =>
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    body: buf,
    headers: {},
    json<T = unknown>(): T {
      if (jsonOverride) {
        return jsonOverride() as T
      }
      return JSON.parse(bodyText) as T
    },
    ok: false,
    status,
    statusText: `Status ${status}`,
    text: () => bodyText,
  }
  return new HttpResponseError(response)
}

beforeEach(() => {
  mockState.calls.length = 0
  mockState.jsonImpl = async () => ({})
  mockState.textImpl = async () => ''
})

test('createBranchRef sends POST with default or custom apiUrl and rethrows 422 directly', async () => {
  await createBranchRef({
    branch: 'npm-publish-v1.0.0',
    repo: 'example-org/repo',
    sha: 'abc123',
    token: 'tok-1',
  })

  assert.equal(mockState.calls.length, 1)
  assert.equal(
    mockState.calls[0]?.url,
    'https://api.github.com/repos/example-org/repo/git/refs',
  )
  assert.equal(mockState.calls[0]?.options?.method, 'POST')
  assert.equal(
    mockState.calls[0]?.options?.body,
    JSON.stringify({ ref: 'refs/heads/npm-publish-v1.0.0', sha: 'abc123' }),
  )
  assert.deepEqual(mockState.calls[0]?.options?.headers, {
    accept: 'application/vnd.github+json',
    authorization: 'Bearer tok-1',
    'content-type': 'application/json',
    'x-github-api-version': '2022-11-28',
  })

  // 422 HttpResponseError is rethrown unwrapped so caller can handle existing ref.
  const err422 = makeHttpError(
    422,
    JSON.stringify({ message: 'Reference already exists' }),
  )
  mockState.jsonImpl = async () => {
    throw err422
  }
  await assert.rejects(
    () =>
      createBranchRef({
        apiUrl: 'https://ghe.example.test/api/v3',
        branch: 'feat',
        repo: 'example-org/repo',
        sha: 'def456',
        token: 'tok-2',
      }),
    err => err === err422,
  )
  assert.equal(
    mockState.calls[1]?.url,
    'https://ghe.example.test/api/v3/repos/example-org/repo/git/refs',
  )

  // Non-422 HttpResponseError is wrapped via githubRefError.
  mockState.jsonImpl = async () => {
    throw makeHttpError(500, JSON.stringify({ message: 'Internal failure' }))
  }
  await assert.rejects(
    () =>
      createBranchRef({
        branch: 'feat',
        repo: 'example-org/repo',
        sha: 'def456',
        token: 'tok-2',
      }),
    /GitHub branch creation for example-org\/repo:feat failed\. Saw: HTTP 500 — Internal failure\. Fix: inspect the GitHub ref validation details/,
  )
})

test('updateBranchRef sends PATCH and formats ruleset, generic, non-JSON, and non-Http errors', async () => {
  await updateBranchRef({
    branch: 'main',
    repo: 'example-org/repo',
    sha: '111',
    token: 'tok',
  })
  assert.equal(
    mockState.calls[0]?.url,
    'https://api.github.com/repos/example-org/repo/git/refs/heads/main',
  )
  assert.equal(mockState.calls[0]?.options?.method, 'PATCH')
  assert.equal(
    mockState.calls[0]?.options?.body,
    JSON.stringify({ force: false, sha: '111' }),
  )

  await updateBranchRef({
    apiUrl: 'https://ghe.example.test',
    branch: 'main',
    force: true,
    repo: 'example-org/repo',
    sha: '222',
    token: 'tok',
  })
  assert.equal(
    mockState.calls[1]?.options?.body,
    JSON.stringify({ force: true, sha: '222' }),
  )

  // 422 with ruleset/protected branch detail + errors array -> bypass fix hint.
  mockState.jsonImpl = async () => {
    throw makeHttpError(
      422,
      JSON.stringify({
        errors: [{ code: 'rule_violation' }],
        message: 'Repository rule violations found on protected branch',
      }),
    )
  }
  await assert.rejects(
    () =>
      updateBranchRef({
        branch: 'main',
        repo: 'example-org/repo',
        sha: '333',
        token: 'tok',
      }),
    /Saw: HTTP 422 — Repository rule violations found on protected branch; \[\{"code":"rule_violation"\}\]\. Fix: grant the release App an explicit bypass/,
  )

  // 422 with non-ruleset detail and non-string message / non-array errors.
  mockState.jsonImpl = async () => {
    throw makeHttpError(422, JSON.stringify({ errors: 'bad', message: 123 }))
  }
  await assert.rejects(
    () =>
      updateBranchRef({
        branch: 'main',
        repo: 'example-org/repo',
        sha: '333',
        token: 'tok',
      }),
    /Saw: HTTP 422\. Fix: inspect the GitHub ref validation details/,
  )

  // Null JSON payload and throwing response.json() -> empty detail.
  mockState.jsonImpl = async () => {
    throw makeHttpError(403, 'null')
  }
  await assert.rejects(
    () =>
      updateBranchRef({
        branch: 'main',
        repo: 'example-org/repo',
        sha: '333',
        token: 'tok',
      }),
    /Saw: HTTP 403\. Fix: inspect the GitHub ref validation details/,
  )

  mockState.jsonImpl = async () => {
    throw makeHttpError(502, 'not-json')
  }
  await assert.rejects(
    () =>
      updateBranchRef({
        branch: 'main',
        repo: 'example-org/repo',
        sha: '333',
        token: 'tok',
      }),
    /Saw: HTTP 502\. Fix: inspect the GitHub ref validation details/,
  )

  // Non-HttpResponseError passes through unchanged.
  const rawErr = new TypeError('socket hang up')
  mockState.jsonImpl = async () => {
    throw rawErr
  }
  await assert.rejects(
    () =>
      updateBranchRef({
        branch: 'main',
        repo: 'example-org/repo',
        sha: '333',
        token: 'tok',
      }),
    err => err === rawErr,
  )
})

test('createTagRef posts refs/tags/<tag> with default or custom apiUrl', async () => {
  await createTagRef({
    repo: 'example-org/repo',
    sha: 'tag-sha-1',
    tag: 'v1.4.3',
    token: 'tok-tag',
  })
  assert.equal(mockState.calls.length, 1)
  assert.equal(
    mockState.calls[0]?.url,
    'https://api.github.com/repos/example-org/repo/git/refs',
  )
  assert.equal(mockState.calls[0]?.options?.method, 'POST')
  assert.equal(
    mockState.calls[0]?.options?.body,
    JSON.stringify({ ref: 'refs/tags/v1.4.3', sha: 'tag-sha-1' }),
  )

  await createTagRef({
    apiUrl: 'https://ghe.example.test',
    repo: 'example-org/repo',
    sha: 'tag-sha-2',
    tag: 'v2.0.0',
    token: 'tok-tag',
  })
  assert.equal(
    mockState.calls[1]?.url,
    'https://ghe.example.test/repos/example-org/repo/git/refs',
  )
})

test('deleteBranchRef deletes ref, swallows 404/422, and rethrows other errors', async () => {
  await deleteBranchRef({
    branch: 'temp-branch',
    repo: 'example-org/repo',
    token: 'tok-del',
  })
  assert.equal(mockState.calls[0]?.kind, 'text')
  assert.equal(
    mockState.calls[0]?.url,
    'https://api.github.com/repos/example-org/repo/git/refs/heads/temp-branch',
  )
  assert.equal(mockState.calls[0]?.options?.method, 'DELETE')

  // Swallows 404 and 422.
  mockState.textImpl = async () => {
    throw makeHttpError(404, '{}')
  }
  await deleteBranchRef({
    apiUrl: 'https://ghe.example.test',
    branch: 'gone',
    repo: 'example-org/repo',
    token: 'tok-del',
  })

  mockState.textImpl = async () => {
    throw makeHttpError(422, '{}')
  }
  await deleteBranchRef({
    branch: 'already-gone',
    repo: 'example-org/repo',
    token: 'tok-del',
  })

  // Rethrows non-404/422 HttpResponseError and non-HttpResponseError.
  const err403 = makeHttpError(403, '{"message":"Forbidden"}')
  mockState.textImpl = async () => {
    throw err403
  }
  await assert.rejects(
    () =>
      deleteBranchRef({
        branch: 'protected',
        repo: 'example-org/repo',
        token: 'tok-del',
      }),
    err => err === err403,
  )

  const netErr = new Error('ECONNRESET')
  mockState.textImpl = async () => {
    throw netErr
  }
  await assert.rejects(
    () =>
      deleteBranchRef({
        branch: 'protected',
        repo: 'example-org/repo',
        token: 'tok-del',
      }),
    err => err === netErr,
  )
})
