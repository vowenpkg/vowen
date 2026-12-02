import assert from 'node:assert/strict'
import test, { mock } from 'node:test'

import {
  fetchGitHub,
  getRecordedRateLimit,
} from '../../../../../../.vowen/scripts/researching-recency/lib/sources/github-request.mts'

const API_URL = 'https://api.github.com/search/issues?q=vowen'
const STATUS_URL = 'https://www.githubstatus.com/api/v2/components.json'

test('getRecordedRateLimit returns undefined before headers are recorded', () => {
  assert.equal(getRecordedRateLimit(), undefined)
  assert.equal(getRecordedRateLimit('graphql'), undefined)
})

test('fetchGitHub handles 429 without rate-limit headers recorded yet', async () => {
  mock.method(globalThis, 'fetch', async () => {
    return new Response('Too many requests', {
      status: 429,
      statusText: 'Too Many Requests',
    })
  })

  await assert.rejects(fetchGitHub(API_URL, {}), error => {
    assert.ok(error instanceof Error)
    assert.equal(error.message, 'GitHub API rate limit exceeded.')
    return true
  })
})

test('fetchGitHub sends token/custom headers, records rate limits, and parses JSON', async () => {
  let capturedHeaders: Record<string, string> | undefined
  mock.method(
    globalThis,
    'fetch',
    async (_input: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>
      return new Response(JSON.stringify({ total_count: 1 }), {
        headers: {
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': '4998',
          'x-ratelimit-reset': '2000000000',
          'x-ratelimit-resource': 'search',
          'x-ratelimit-used': '2',
        },
        status: 200,
      })
    },
  )

  const data = await fetchGitHub<{ total_count: number }>(API_URL, {
    headers: { 'X-Custom': 'yes' },
    token: 'ghp_secret',
  })
  assert.deepEqual(data, { total_count: 1 })
  assert.equal(capturedHeaders?.['Authorization'], 'Bearer ghp_secret')
  assert.equal(capturedHeaders?.['Accept'], 'application/vnd.github.v3+json')
  assert.equal(capturedHeaders?.['X-Custom'], 'yes')
  assert.deepEqual(getRecordedRateLimit('search'), {
    limit: 5000,
    remaining: 4998,
    resetEpochSeconds: 2_000_000_000,
    resource: 'search',
    used: 2,
  })
})

test('fetchGitHub ignores responses with no finite rate-limit headers and records partial ones', async () => {
  let step = 0
  mock.method(globalThis, 'fetch', async () => {
    step += 1
    if (step === 1) {
      return new Response('{"ok":true}', { status: 200 })
    }
    return new Response('{"ok":true}', {
      headers: { 'x-ratelimit-remaining': '42' },
      status: 200,
    })
  })

  await fetchGitHub(API_URL, {})
  assert.equal(getRecordedRateLimit('core'), undefined)

  await fetchGitHub(API_URL, {})
  assert.deepEqual(getRecordedRateLimit('core'), {
    limit: undefined,
    remaining: 42,
    resetEpochSeconds: undefined,
    resource: 'core',
    used: undefined,
  })
})

test('fetchGitHub throws on empty 200 body and malformed JSON body', async () => {
  let step = 0
  mock.method(globalThis, 'fetch', async () => {
    step += 1
    if (step === 1) {
      return new Response('', { status: 200 })
    }
    return new Response('{broken json', { status: 200 })
  })

  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /GitHub API returned HTTP 200 with empty body/,
  )
  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /Failed to parse GitHub API response:/,
  )
})

test('fetchGitHub classifies 403/429 rate limits with retry-after seconds, date, reset epoch, and unauthenticated hint', async () => {
  const futureDate = new Date(Date.now() + 60_000).toUTCString()
  const resetEpoch = String(Math.floor(Date.now() / 1000) + 120)

  let step = 0
  mock.method(globalThis, 'fetch', async () => {
    step += 1
    if (step === 1) {
      return new Response('abuse detection mechanism triggered', {
        headers: {
          'retry-after': '45',
          'x-ratelimit-limit': '60',
        },
        status: 403,
        statusText: 'Forbidden',
      })
    }
    if (step === 2) {
      return new Response('API rate limit exceeded', {
        headers: {
          'retry-after': futureDate,
          'x-ratelimit-limit': '5000',
        },
        status: 403,
        statusText: 'Forbidden',
      })
    }
    return new Response('Too many requests', {
      headers: {
        'x-ratelimit-limit': '5000',
        'x-ratelimit-reset': resetEpoch,
      },
      status: 429,
      statusText: 'Too Many Requests',
    })
  })

  await assert.rejects(fetchGitHub(API_URL, {}), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /GitHub API rate limit exceeded\. Resets at /)
    assert.match(error.message, /UNAUTHENTICATED \(60\/hour\)/)
    return true
  })

  await assert.rejects(fetchGitHub(API_URL, {}), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /GitHub API rate limit exceeded\. Resets at /)
    assert.doesNotMatch(error.message, /UNAUTHENTICATED/)
    return true
  })

  await assert.rejects(fetchGitHub(API_URL, {}), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /GitHub API rate limit exceeded\. Resets at /)
    return true
  })
})

test('fetchGitHub throws plain API errors for non-rate-limit 4xx responses', async () => {
  let step = 0
  mock.method(globalThis, 'fetch', async () => {
    step += 1
    if (step === 1) {
      return new Response('Access denied by policy', {
        headers: { 'x-ratelimit-remaining': '10' },
        status: 403,
        statusText: 'Forbidden',
      })
    }
    return new Response('Not Found', {
      status: 404,
      statusText: 'Not Found',
    })
  })

  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /^Error: GitHub API error 403: Forbidden$/,
  )
  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /^Error: GitHub API error 404: Not Found$/,
  )
})

test('fetchGitHub appends GitHub status context for network failures and 5xx errors', async () => {
  let scenario = 0
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url !== STATUS_URL) {
      if (scenario === 0) {
        throw new Error('socket hang up')
      }
      return new Response('Bad Gateway', {
        status: 502,
        statusText: 'Bad Gateway',
      })
    }
    if (scenario === 0) {
      return new Response(
        JSON.stringify({
          components: [
            { id: 'br0l2tvcx85d', name: 'Actions', status: 'major_outage' },
            { id: 'ignored-id', name: 'Other', status: 'major_outage' },
          ],
        }),
        { status: 200 },
      )
    }
    if (scenario === 1) {
      return new Response(
        JSON.stringify({
          components: [
            {
              id: 'brv1bkgrwx7q',
              name: 'API Requests',
              status: 'operational',
            },
          ],
        }),
        { status: 200 },
      )
    }
    if (scenario === 2) {
      return new Response('Status down', { status: 500 })
    }
    if (scenario === 3) {
      return new Response('{}', { status: 200 })
    }
    throw new Error('status unreachable')
  })

  scenario = 0
  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /GitHub API request failed:.*Actions: major_outage/s,
  )

  scenario = 1
  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /GitHub API error 502: Bad Gateway\.[\s\S]*all monitored components operational/,
  )

  scenario = 2
  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /GitHub API error 502: Bad Gateway\.\s*\(githubstatus\.com unreachable/,
  )

  scenario = 3
  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /all monitored components operational/,
  )

  scenario = 4
  await assert.rejects(
    fetchGitHub(API_URL, {}),
    /GitHub API error 502: Bad Gateway\.\s*\(githubstatus\.com unreachable/,
  )
})
