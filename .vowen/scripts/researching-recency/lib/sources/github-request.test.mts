import { afterEach, describe, expect, it, vi } from 'vitest'

import { fetchGitHub, getRecordedRateLimit } from './github-request.mts'

describe('GitHub source request', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('records rate-limit headers from successful responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('{"items":[]}', {
          headers: {
            'x-ratelimit-limit': '5000',
            'x-ratelimit-remaining': '4999',
            'x-ratelimit-reset': '2000000000',
            'x-ratelimit-resource': 'search',
            'x-ratelimit-used': '1',
          },
        }),
      ),
    )

    await fetchGitHub('https://api.github.com/search/issues', {})
    expect(getRecordedRateLimit('search')).toEqual({
      limit: 5000,
      remaining: 4999,
      resetEpochSeconds: 2_000_000_000,
      resource: 'search',
      used: 1,
    })
  })

  it('classifies rate-limit responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('{"message":"API rate limit exceeded"}', {
          status: 403,
          statusText: 'Forbidden',
          headers: {
            'x-ratelimit-limit': '60',
            'x-ratelimit-remaining': '0',
          },
        }),
      ),
    )

    await expect(
      fetchGitHub('https://api.github.com/search/issues', {}),
    ).rejects.toThrow(
      'GitHub API rate limit exceeded. This request went out UNAUTHENTICATED',
    )
  })

  it('adds GitHub status context to server errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response('{"message":"server error"}', {
            status: 503,
            statusText: 'Unavailable',
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              components: [
                {
                  id: 'brv1bkgrwx7q',
                  name: 'API Requests',
                  status: 'degraded_performance',
                },
              ],
            }),
          ),
        ),
    )

    await expect(
      fetchGitHub('https://api.github.com/search/issues', {}),
    ).rejects.toThrow('API Requests: degraded_performance')
  })
})
