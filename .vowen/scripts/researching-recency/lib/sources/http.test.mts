import { afterEach, describe, expect, it, vi } from 'vitest'

import { httpJson } from './http.mts'

describe('source HTTP transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('rejects unsupported URL schemes before making a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(httpJson('file:///etc/passwd')).rejects.toThrow(
      'Unsupported URL scheme: file:',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('strips credentials across origins while following redirects', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://other.example/result' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('{"ok":true}', {
          headers: { 'content-type': 'application/json' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      httpJson('https://api.example/start', {
        headers: { Authorization: 'Bearer test', 'X-Trace': 'trace' },
      }),
    ).resolves.toEqual({ ok: true })
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer test',
    })
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
      'X-Trace': 'trace',
    })
    expect(
      Object.keys(fetchMock.mock.calls[1]?.[1]?.headers ?? {}).some(
        key => key.toLowerCase() === 'authorization',
      ),
    ).toBe(false)
  })

  it('blocks HTTPS-to-HTTP redirects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: 'http://api.example/result' },
        }),
      ),
    )

    await expect(httpJson('https://api.example/start')).rejects.toThrow(
      'Redirect from HTTPS to HTTP is not allowed',
    )
  })
})
