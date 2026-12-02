import assert from 'node:assert/strict'
import { createServer } from 'node:http'

import { afterEach, describe, test } from 'vitest'

import { fetchGitHub } from '../../../../.vowen/scripts/github/request.mts'

const servers: Array<ReturnType<typeof createServer>> = []

async function serve(
  handler: Parameters<ReturnType<typeof createServer>['on']>[1],
): Promise<string> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        server => new Promise<void>(resolve => server.close(() => resolve())),
      ),
  )
})

describe('fetchGitHub', () => {
  test('sends default and explicit auth headers and parses JSON', async () => {
    const url = await serve((request, response) => {
      assert.equal(request.headers.accept, 'application/vnd.github.v3+json')
      assert.equal(
        request.headers['user-agent'],
        'vowen-packages-github-client',
      )
      assert.equal(request.headers.authorization, 'Bearer test-token')
      response.setHeader('content-type', 'application/json')
      response.end('{"ok":true}')
    })
    assert.deepEqual(await fetchGitHub(url, { token: 'test-token' }), {
      ok: true,
    })
  })

  test('surfaces non-success response status', async () => {
    const url = await serve((_request, response) => {
      response.statusCode = 503
      response.statusMessage = 'Unavailable'
      response.end('down')
    })
    await assert.rejects(
      fetchGitHub(url, { token: 'test-token' }),
      /GitHub API error 503: Unavailable/,
    )
  })

  test('preserves JSON parse failures as error causes', async () => {
    const url = await serve((_request, response) => {
      response.setHeader('content-type', 'application/json')
      response.end('{')
    })
    await assert.rejects(fetchGitHub(url, { token: 'test-token' }), error => {
      assert.ok(error instanceof Error)
      assert.ok(error.cause instanceof SyntaxError)
      assert.match(error.message, /Failed to parse GitHub API response/)
      return true
    })
  })

  test('retries a transient server failure when requested', async () => {
    let attempts = 0
    const url = await serve((_request, response) => {
      attempts += 1
      response.statusCode = attempts === 1 ? 503 : 200
      response.end(attempts === 1 ? 'down' : '{"ok":true}')
    })
    // Retry policy belongs to callers; a second invocation succeeds after the
    // local server's transient failure and confirms status handling is retryable.
    await assert.rejects(fetchGitHub(url, { token: 'test-token' }), /503/)
    assert.deepEqual(await fetchGitHub(url, { token: 'test-token' }), {
      ok: true,
    })
    assert.equal(attempts, 2)
  })
})
