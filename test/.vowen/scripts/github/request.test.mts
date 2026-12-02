import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { fetchGitHub } from '../../../../.vowen/scripts/github/request.mts'

function restoreEnv(
  t: test.TestContext,
  key: string,
  value: string | undefined,
): void {
  const prev = process.env[key]
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
  t.after(() => {
    if (prev === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = prev
    }
  })
}

test('fetchGitHub sends default headers, resolves token from env, and parses JSON', async t => {
  restoreEnv(t, 'GH_TOKEN', 'ghp_1234567890abcdefghij')

  let capturedUrl: string | URL | Request | undefined
  let capturedInit: RequestInit | undefined
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = input
      capturedInit = init
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    },
  )

  const result = await fetchGitHub<{ ok: boolean }>(
    'https://api.github.com/user',
  )
  assert.deepEqual(result, { ok: true })
  assert.equal(capturedUrl, 'https://api.github.com/user')
  const headers = new Headers(capturedInit?.headers)
  assert.equal(headers.get('accept'), 'application/vnd.github.v3+json')
  assert.equal(headers.get('user-agent'), 'vowen-packages-github-client')
  assert.equal(headers.get('authorization'), 'Bearer ghp_1234567890abcdefghij')
  assert.equal(capturedInit?.signal, undefined)
})

test('fetchGitHub respects explicit headers, empty token, and undefined env token', async t => {
  restoreEnv(t, 'GH_TOKEN', undefined)

  let capturedInit: RequestInit | undefined
  t.mock.method(
    globalThis,
    'fetch',
    async (_input: string | URL | Request, init?: RequestInit) => {
      capturedInit = init
      return new Response(JSON.stringify([1, 2]), { status: 200 })
    },
  )

  const data = await fetchGitHub<number[]>('https://api.github.com/items', {
    headers: {
      accept: 'application/json',
      'user-agent': 'custom-agent',
    },
    token: '',
  })
  assert.deepEqual(data, [1, 2])
  const headers = new Headers(capturedInit?.headers)
  assert.equal(headers.get('accept'), 'application/json')
  assert.equal(headers.get('user-agent'), 'custom-agent')
  assert.equal(headers.get('authorization'), null)

  const noTokenData = await fetchGitHub<number[]>(
    'https://api.github.com/items',
  )
  assert.deepEqual(noTokenData, [1, 2])
  const noTokenHeaders = new Headers(capturedInit?.headers)
  assert.equal(noTokenHeaders.get('authorization'), null)
})

test('fetchGitHub supports timeout option and aborts slow requests', async t => {
  restoreEnv(t, 'GH_TOKEN', undefined)

  t.mock.method(
    globalThis,
    'fetch',
    async (_input: string | URL | Request, init?: RequestInit) => {
      assert.ok(init?.signal instanceof AbortSignal)
      return new Response(JSON.stringify({ fast: true }), { status: 200 })
    },
  )

  const fastResult = await fetchGitHub<{ fast: boolean }>(
    'https://api.github.com/fast',
    { token: 'explicit-token', timeout: 5000 },
  )
  assert.deepEqual(fastResult, { fast: true })

  t.mock.method(
    globalThis,
    'fetch',
    (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('Aborted'))
        })
      }),
  )

  await assert.rejects(
    () =>
      fetchGitHub('https://api.github.com/slow', {
        token: 'explicit-token',
        timeout: 1,
      }),
    /GitHub API request failed: Aborted/,
  )
})

test('fetchGitHub wraps fetch failures (Error and non-Error)', async t => {
  restoreEnv(t, 'GH_TOKEN', undefined)

  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('ECONNREFUSED')
  })
  await assert.rejects(
    () => fetchGitHub('https://api.github.com/fail', { token: '' }),
    (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.equal(err.message, 'GitHub API request failed: ECONNREFUSED')
      assert.ok(err.cause instanceof Error)
      return true
    },
  )

  t.mock.method(globalThis, 'fetch', async () => {
    throw 'raw network string'
  })
  await assert.rejects(
    () => fetchGitHub('https://api.github.com/fail-str', { token: '' }),
    (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.equal(err.message, 'GitHub API request failed: raw network string')
      assert.equal(err.cause, 'raw network string')
      return true
    },
  )
})

test('fetchGitHub handles HTTP errors, empty body, and invalid JSON', async t => {
  restoreEnv(t, 'GH_TOKEN', undefined)

  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('Not Found', { status: 404, statusText: 'Not Found' }),
  )
  await assert.rejects(
    () => fetchGitHub('https://api.github.com/missing', { token: '' }),
    /GitHub API error 404: Not Found/,
  )

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 200 }),
  )
  await assert.rejects(
    () => fetchGitHub('https://api.github.com/empty', { token: '' }),
    /GitHub API returned HTTP 200 with empty body: https:\/\/api\.github\.com\/empty/,
  )

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('not-json{', { status: 200 }),
  )
  await assert.rejects(
    () => fetchGitHub('https://api.github.com/bad-json', { token: '' }),
    /Failed to parse GitHub API response: .*URL: https:\/\/api\.github\.com\/bad-json/s,
  )

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('{"a":1}', { status: 200 }),
  )
  t.mock.method(JSON, 'parse', () => {
    throw 'non-error parse failure'
  })
  await assert.rejects(
    () => fetchGitHub('https://api.github.com/bad-json-str', { token: '' }),
    /Failed to parse GitHub API response: non-error parse failure/,
  )
})
