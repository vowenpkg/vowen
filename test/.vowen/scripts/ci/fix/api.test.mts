import assert from 'node:assert/strict'
import test, { after, before, describe, mock } from 'node:test'

import type * as ApiModule from '../../../../../.vowen/scripts/ci/fix/api.mts'

let fetchHandler: (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response> = async () => {
  throw new Error('Unexpected fetch call without mock handler')
}

let api: typeof ApiModule

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  })
}

describe('ci/fix/api', () => {
  before(async () => {
    mock.method(
      globalThis,
      'fetch',
      (input: string | URL | Request, init?: RequestInit) =>
        fetchHandler(input, init),
    )
    api = await import('../../../../../.vowen/scripts/ci/fix/api.mts')
  })

  after(() => {
    mock.restoreAll()
  })

  test('fetchCiMonitorResponse sends GitHub headers with and without token', async () => {
    const seenHeaders: Array<Record<string, string>> = []
    fetchHandler = async (_input, init) => {
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>)
      return jsonResponse({ ok: true })
    }

    const now = 1000
    const deps = {
      fetch: globalThis.fetch,
      now: () => now,
      sleep: async () => {},
    }

    const withToken = await api.fetchCiMonitorResponse<{ ok: boolean }>(
      'https://api.github.com/test',
      { repo: 'o/r', token: 'secret-token', deadlineMs: 10_000 },
      deps,
    )
    assert.deepEqual(withToken, { ok: true })
    assert.equal(seenHeaders[0]?.['Authorization'], 'Bearer secret-token')
    assert.equal(seenHeaders[0]?.['Accept'], 'application/vnd.github+json')
    assert.equal(seenHeaders[0]?.['X-GitHub-Api-Version'], '2022-11-28')

    const withoutToken = await api.fetchCiMonitorResponse<{ ok: boolean }>(
      'https://api.github.com/test',
      { repo: 'o/r', token: undefined, deadlineMs: 10_000 },
      deps,
    )
    assert.deepEqual(withoutToken, { ok: true })
    assert.equal('Authorization' in (seenHeaders[1] ?? {}), false)
  })

  test('fetchCiMonitorResponse enforces deadlines before and after fetch', async () => {
    let now = 5000
    const deps = {
      fetch: async () => {
        now = 6000
        return jsonResponse({ ok: true })
      },
      now: () => now,
      sleep: async () => {},
    }

    await assert.rejects(
      () =>
        api.fetchCiMonitorResponse(
          'https://api.github.com/test',
          { repo: 'o/r', token: undefined, deadlineMs: 5000 },
          deps,
        ),
      /monitor deadline elapsed/u,
    )

    now = 5000
    await assert.rejects(
      () =>
        api.fetchCiMonitorResponse(
          'https://api.github.com/test',
          { repo: 'o/r', token: undefined, deadlineMs: 6000 },
          deps,
        ),
      /response arrived after the monitor deadline/u,
    )
  })

  test('fetchCiMonitorResponse handles 403/429 rate limits, sleeps, and exhausts retries', async () => {
    const sleepCalls: number[] = []
    let now = 1000
    let callCount = 0

    const deps = {
      fetch: async () => {
        callCount += 1
        if (callCount === 1) {
          return jsonResponse({}, 429, { 'x-ratelimit-reset': '125' })
        }
        return jsonResponse({ recovered: true })
      },
      now: () => now,
      sleep: async (ms: number) => {
        sleepCalls.push(ms)
        now += ms
      },
    }

    const result = await api.fetchCiMonitorResponse<{ recovered: boolean }>(
      'https://api.github.com/rate',
      { repo: 'o/r', token: 't', deadlineMs: 200_000 },
      deps,
    )
    assert.deepEqual(result, { recovered: true })
    assert.deepEqual(sleepCalls, [60_000, 60_000, 4000])

    // Missing or non-future reset header throws immediately.
    now = 10_000
    await assert.rejects(
      () =>
        api.fetchCiMonitorResponse(
          'https://api.github.com/rate',
          { repo: 'o/r', token: undefined, deadlineMs: 50_000 },
          {
            fetch: async () => jsonResponse({}, 403),
            now: () => now,
            sleep: async () => {},
          },
        ),
      /rate limit without a future reset time/u,
    )

    await assert.rejects(
      () =>
        api.fetchCiMonitorResponse(
          'https://api.github.com/rate',
          { repo: 'o/r', token: undefined, deadlineMs: 50_000 },
          {
            fetch: async () =>
              jsonResponse({}, 429, { 'x-ratelimit-reset': '10' }),
            now: () => now,
            sleep: async () => {},
          },
        ),
      /rate limit without a future reset time/u,
    )

    // Reset after deadline throws.
    await assert.rejects(
      () =>
        api.fetchCiMonitorResponse(
          'https://api.github.com/rate',
          { repo: 'o/r', token: undefined, deadlineMs: 20_000 },
          {
            fetch: async () =>
              jsonResponse({}, 429, { 'x-ratelimit-reset': '20' }),
            now: () => now,
            sleep: async () => {},
          },
        ),
      /after the monitor deadline/u,
    )

    // Retry budget exhausted on 3rd rate-limit response.
    let retryAttempt = 0
    await assert.rejects(
      () =>
        api.fetchCiMonitorResponse(
          'https://api.github.com/rate',
          { repo: 'o/r', token: undefined, deadlineMs: 100_000 },
          {
            fetch: async () => {
              retryAttempt += 1
              return jsonResponse({}, 403, {
                'x-ratelimit-reset': String(10 + retryAttempt * 5),
              })
            },
            now: () => now,
            sleep: async ms => {
              now += ms
            },
          },
        ),
      /rate-limit retry budget exhausted/u,
    )
  })

  test('fetchCiMonitorResponse throws on non-ok HTTP status and supports defaultDeps sleep', async t => {
    await assert.rejects(
      () =>
        api.fetchCiMonitorResponse(
          'https://api.github.com/err',
          { repo: 'o/r', token: undefined, deadlineMs: Date.now() + 10_000 },
          {
            fetch: async () => jsonResponse({ message: 'bad' }, 500),
            now: () => 1000,
            sleep: async () => {},
          },
        ),
      /GitHub Actions API returned HTTP 500/u,
    )

    let fakeNow = 1995
    t.mock.method(Date, 'now', () => fakeNow)
    let attempts = 0
    fetchHandler = async () => {
      attempts += 1
      if (attempts === 1) {
        return jsonResponse({}, 429, { 'x-ratelimit-reset': '2' })
      }
      return jsonResponse({ ok: true })
    }
    const timeoutMock = t.mock.method(
      globalThis,
      'setTimeout',
      (cb: () => void) => {
        fakeNow = 2000
        cb()
        return 0 as unknown as ReturnType<typeof setTimeout>
      },
    )
    const res = await api.fetchCiMonitorResponse<{ ok: boolean }>(
      'https://api.github.com/default-deps',
      { repo: 'o/r', token: undefined, deadlineMs: 10_000 },
    )
    assert.deepEqual(res, { ok: true })
    assert.equal(timeoutMock.mock.callCount(), 1)
  })

  test('listCiRunsViaApi normalizes runs and validates workflow_runs', async () => {
    let seenUrl = ''
    fetchHandler = async input => {
      seenUrl = String(input)
      return jsonResponse({
        workflow_runs: [
          {
            id: 42,
            status: 'completed',
            conclusion: 'success',
            event: 'push',
            head_sha: 'abc',
            path: '.github/workflows/ci-gates.yml@refs/heads/main',
            head_branch: 'main',
            repository: { full_name: 'owner/repo' },
          },
          {
            id: 43,
            status: 'queued',
            conclusion: null,
          },
        ],
      })
    }

    const runs = await api.listCiRunsViaApi({
      repo: 'owner/repo',
      token: 'tok',
      deadlineMs: Date.now() + 10_000,
      branch: 'feat/x',
      sha: 'deadbeef',
    })
    assert.match(seenUrl, /workflows\/ci-gates\.yml\/runs\?/u)
    assert.match(seenUrl, /head_sha=deadbeef&branch=feat%2Fx&per_page=100/u)
    assert.deepEqual(runs, [
      {
        conclusion: 'success',
        databaseId: 42,
        event: 'push',
        headSha: 'abc',
        status: 'completed',
        workflowPath: '.github/workflows/ci-gates.yml',
        branch: 'main',
        repository: 'owner/repo',
      },
      {
        conclusion: null,
        databaseId: 43,
        event: undefined,
        headSha: undefined,
        status: 'queued',
        workflowPath: undefined,
        branch: undefined,
        repository: undefined,
      },
    ])

    fetchHandler = async input => {
      seenUrl = String(input)
      return jsonResponse({ workflow_runs: 'not-an-array' })
    }
    await assert.rejects(
      () =>
        api.listCiRunsViaApi({
          repo: 'owner/repo',
          token: undefined,
          deadlineMs: Date.now() + 10_000,
          branch: 'main',
          sha: 'abc',
          workflow: 'custom workflow.yml',
        }),
      /missing workflow run list/u,
    )
    assert.match(seenUrl, /workflows\/custom%20workflow\.yml\/runs\?/u)
  })

  test('readCiRunViaApi returns normalized run and rejects malformed entries', async () => {
    fetchHandler = async () =>
      jsonResponse({
        id: 99,
        status: 'in_progress',
        conclusion: null,
        event: 'pull_request',
        head_sha: '1234',
        path: '.github/workflows/test.yml@main',
        head_branch: 'pr-1',
        repository: { full_name: 'o/r' },
      })

    const run = await api.readCiRunViaApi({
      repo: 'o/r',
      token: undefined,
      deadlineMs: Date.now() + 10_000,
      runId: 99,
    })
    assert.equal(run.databaseId, 99)
    assert.equal(run.workflowPath, '.github/workflows/test.yml')

    fetchHandler = async () => jsonResponse(null)
    await assert.rejects(
      () =>
        api.readCiRunViaApi({
          repo: 'o/r',
          token: undefined,
          deadlineMs: Date.now() + 10_000,
          runId: 99,
        }),
      /malformed run/u,
    )
  })

  test('listCiJobsViaApi paginates jobs and rejects malformed or inconsistent pages', async () => {
    let pageCalls = 0
    fetchHandler = async input => {
      pageCalls += 1
      const url = String(input)
      if (url.endsWith('page=1')) {
        return jsonResponse({ total_count: 3, jobs: [{ id: 1 }, { id: 2 }] })
      }
      return jsonResponse({ total_count: 3, jobs: [{ id: 3 }] })
    }

    const jobs = await api.listCiJobsViaApi({
      repo: 'o/r',
      token: undefined,
      deadlineMs: Date.now() + 10_000,
      runId: 7,
    })
    assert.equal(pageCalls, 2)
    assert.deepEqual(jobs, [{ id: 1 }, { id: 2 }, { id: 3 }])

    // Malformed payloads.
    for (const payload of [
      { total_count: 1, jobs: 'nope' },
      { total_count: -1, jobs: [] },
      { total_count: 1.5, jobs: [] },
    ]) {
      fetchHandler = async () => jsonResponse(payload)
      await assert.rejects(
        () =>
          api.listCiJobsViaApi({
            repo: 'o/r',
            token: undefined,
            deadlineMs: Date.now() + 10_000,
            runId: 7,
          }),
        /malformed job list/u,
      )
    }

    // Empty page when total_count > 0.
    fetchHandler = async () => jsonResponse({ total_count: 2, jobs: [] })
    await assert.rejects(
      () =>
        api.listCiJobsViaApi({
          repo: 'o/r',
          token: undefined,
          deadlineMs: Date.now() + 10_000,
          runId: 7,
        }),
      /incomplete or changing job list/u,
    )

    // More jobs returned than total_count.
    fetchHandler = async () =>
      jsonResponse({ total_count: 1, jobs: [{ id: 1 }, { id: 2 }] })
    await assert.rejects(
      () =>
        api.listCiJobsViaApi({
          repo: 'o/r',
          token: undefined,
          deadlineMs: Date.now() + 10_000,
          runId: 7,
        }),
      /incomplete or changing job list/u,
    )

    // Exceeding 100-page bound.
    fetchHandler = async () =>
      jsonResponse({ total_count: 200, jobs: [{ id: 1 }] })
    await assert.rejects(
      () =>
        api.listCiJobsViaApi({
          repo: 'o/r',
          token: undefined,
          deadlineMs: Date.now() + 10_000,
          runId: 7,
        }),
      /job pagination exceeded its bound/u,
    )
  })
})
