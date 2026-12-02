import assert from 'node:assert/strict'
import test from 'node:test'

import {
  errorMessage,
  httpJson,
  httpResponse,
  httpText,
} from '../../../../../../.vowen/scripts/researching-recency/lib/sources/http.mts'

type FetchMock = (
  input: string | URL | Request,
  init?: RequestInit | undefined,
) => Promise<Response>

function stubFetch(t: test.TestContext, impl: FetchMock): void {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = impl as typeof fetch
}

function stubEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<
    string,
    { hadOwn: boolean; value: string | undefined }
  >()
  for (const key of Object.keys(overrides)) {
    previous.set(key, {
      hadOwn: Object.hasOwn(process.env, key),
      value: process.env[key],
    })
    const nextValue = overrides[key]
    if (nextValue === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = nextValue
    }
  }
  t.after(() => {
    for (const [key, entry] of previous) {
      if (entry.hadOwn && entry.value !== undefined) {
        process.env[key] = entry.value
      } else {
        delete process.env[key]
      }
    }
  })
}

test('errorMessage re-export formats Error and unknown values', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom')
  assert.equal(errorMessage(null), 'Unknown error')
})

test('httpResponse rejects invalid and non-HTTP URLs without calling fetch', async t => {
  let called = 0
  stubFetch(t, async () => {
    called += 1
    return new Response('ok')
  })

  await assert.rejects(() => httpResponse('not-a-valid-url'), TypeError)
  await assert.rejects(
    () => httpResponse('ftp://example.test/file'),
    /Unsupported URL scheme: ftp:/,
  )
  assert.equal(called, 0)
})

test('httpResponse constructs User-Agent with default, INLINED_LIB_VERSION, and sanitized SOCKET_CALLER_USER_AGENT', async t => {
  const seenHeaders: Array<Record<string, string>> = []
  stubFetch(t, async (_input, init) => {
    seenHeaders.push({ ...(init?.headers as Record<string, string>) })
    return new Response('ok', { status: 200, statusText: 'OK' })
  })

  stubEnv(t, {
    INLINED_LIB_VERSION: undefined,
    SOCKET_CALLER_USER_AGENT: undefined,
  })
  await httpResponse('http://example.test/one')
  assert.match(
    seenHeaders[0]!['User-Agent']!,
    /^socketsecurity-lib\/0\.0\.0 node\//,
  )

  stubEnv(t, {
    INLINED_LIB_VERSION: '1.2.3',
    SOCKET_CALLER_USER_AGENT: `my-cli\u0001\u007f  extra   ${'x'.repeat(300)}`,
  })
  await httpResponse('https://example.test/two')
  const ua = seenHeaders[1]!['User-Agent']!
  assert.match(ua, /^socketsecurity-lib\/1\.2\.3 node\//)
  assert.ok(ua.includes('my-cli extra '))
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(ua))
  const suffix = ua.split(' my-cli ')[1]!
  assert.ok(suffix.length <= 256)

  stubEnv(t, {
    INLINED_LIB_VERSION: '2.0.0',
    SOCKET_CALLER_USER_AGENT: '\u0001 \u001f \u007f',
  })
  await httpResponse('https://example.test/three')
  assert.equal(
    seenHeaders[2]!['User-Agent'],
    `socketsecurity-lib/2.0.0 node/${process.version} ${process.platform}/${process.arch}`,
  )
})

test('httpResponse returns body, headers, ok, status, statusText and passes method/body', async t => {
  let capturedInit: RequestInit | undefined
  let capturedUrl: string | undefined
  stubFetch(t, async (input, init) => {
    capturedUrl = String(input)
    capturedInit = init
    return new Response('hello', {
      headers: { 'x-reply': 'yes' },
      status: 201,
      statusText: 'Created',
    })
  })

  const res = await httpResponse('https://example.test/items', {
    body: 'payload',
    headers: { 'X-Custom': 'val' },
    method: 'POST',
    timeout: 5000,
  })

  assert.equal(capturedUrl, 'https://example.test/items')
  assert.equal(capturedInit?.method, 'POST')
  assert.equal(capturedInit?.body, 'payload')
  assert.equal(capturedInit?.redirect, 'manual')
  assert.equal(
    (capturedInit?.headers as Record<string, string> | undefined)?.['X-Custom'],
    'val',
  )
  assert.equal(res.ok, true)
  assert.equal(res.status, 201)
  assert.equal(res.statusText, 'Created')
  assert.equal(res.headers.get('x-reply'), 'yes')
  assert.equal(new TextDecoder().decode(res.body), 'hello')
})

test('httpResponse handles redirects: same-origin, cross-origin credential stripping, missing location, unsupported scheme, HTTPS->HTTP, and max redirects', async t => {
  const calls: Array<{ headers: Record<string, string>; url: string }> = []

  // Same-origin relative redirect preserves credentials; 302 without location stops redirecting.
  stubFetch(t, async (input, init) => {
    const url = String(input)
    calls.push({
      headers: { ...(init?.headers as Record<string, string>) },
      url,
    })
    if (url.endsWith('/start')) {
      return new Response(null, {
        headers: { location: '/middle' },
        status: 301,
      })
    }
    if (url.endsWith('/middle')) {
      return new Response(null, {
        headers: { location: 'https://other.example/end' },
        status: 307,
      })
    }
    return new Response('done', { status: 302 })
  })

  const res = await httpResponse('https://origin.example/start', {
    headers: {
      Authorization: 'Bearer secret',
      Cookie: 'a=b',
      'Proxy-Authenticate': 'Basic',
      'Proxy-Authorization': 'Basic creds',
      'X-Keep': 'kept',
    },
  })
  assert.equal(res.status, 302)
  assert.equal(calls.length, 3)
  assert.equal(calls[0]!.url, 'https://origin.example/start')
  assert.equal(calls[1]!.url, 'https://origin.example/middle')
  assert.equal(calls[1]!.headers['Authorization'], 'Bearer secret')
  assert.equal(calls[1]!.headers['Cookie'], 'a=b')
  assert.equal(calls[2]!.url, 'https://other.example/end')
  assert.equal(calls[2]!.headers['Authorization'], undefined)
  assert.equal(calls[2]!.headers['Cookie'], undefined)
  assert.equal(calls[2]!.headers['Proxy-Authenticate'], undefined)
  assert.equal(calls[2]!.headers['Proxy-Authorization'], undefined)
  assert.equal(calls[2]!.headers['X-Keep'], 'kept')

  // Unsupported redirect scheme.
  stubFetch(t, async () => {
    return new Response(null, {
      headers: { location: 'file:///etc/passwd' },
      status: 302,
    })
  })
  await assert.rejects(
    () => httpResponse('https://origin.example/bad-scheme'),
    /Redirect Location has an unsupported scheme: file:\/\/\/etc\/passwd/,
  )

  // HTTPS to HTTP downgrade blocked.
  stubFetch(t, async () => {
    return new Response(null, {
      headers: { location: 'http://origin.example/downgrade' },
      status: 302,
    })
  })
  await assert.rejects(
    () => httpResponse('https://origin.example/start'),
    /Redirect from HTTPS to HTTP is not allowed/,
  )

  // Too many redirects (> 5).
  let count = 0
  stubFetch(t, async () => {
    count += 1
    return new Response(null, {
      headers: { location: `https://origin.example/hop-${count}` },
      status: 302,
    })
  })
  await assert.rejects(
    () => httpResponse('https://origin.example/hop-0'),
    /Too many redirects \(exceeded maximum: 5\)/,
  )
  assert.equal(count, 6)
})

test('httpResponse enriches timeout and network error codes', async t => {
  // Timeout error when signal aborts.
  stubFetch(t, (_input, init) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(init.signal?.reason ?? new Error('aborted')),
        { once: true },
      )
    })
  })
  await assert.rejects(
    () =>
      httpResponse('https://example.test/slow', {
        method: 'POST',
        timeout: 10,
      }),
    /POST request timed out after 10ms: https:\/\/example\.test\/slow/,
  )

  // Known guidance error codes via Error.cause and directly on thrown error.
  const codes: Array<[string, RegExp]> = [
    ['ECONNREFUSED', /Connection refused/],
    ['ENOTFOUND', /DNS lookup failed/],
    ['ETIMEDOUT', /Connection timed out/],
    ['ECONNRESET', /Connection reset by server/],
    ['EPIPE', /Broken pipe/],
    ['CERT_HAS_EXPIRED', /SSL\/TLS certificate error/],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', /SSL\/TLS certificate error/],
    ['ECUSTOM', /Error code: ECUSTOM/],
  ]

  for (const [code, pattern] of codes) {
    stubFetch(t, async () => {
      const inner = Object.assign(new Error('socket fail'), { code })
      throw new TypeError('fetch failed', { cause: inner })
    })
    await assert.rejects(
      () => httpResponse('https://example.test/fail'),
      pattern,
    )
  }

  // Code directly on error (no Error.cause).
  stubFetch(t, async () => {
    throw Object.assign(new Error('direct fail'), { code: 'ENOTFOUND' })
  })
  await assert.rejects(
    () => httpResponse('https://example.test/direct'),
    /DNS lookup failed/,
  )

  // Error without code or non-Error thrown value.
  stubFetch(t, async () => {
    throw 'plain string error'
  })
  await assert.rejects(
    () => httpResponse('https://example.test/plain'),
    err => {
      assert.ok(err instanceof Error)
      assert.equal(
        err.message,
        'GET request failed: https://example.test/plain',
      )
      return true
    },
  )
})

test('httpJson sets headers, parses JSON, and handles HTTP and JSON errors', async t => {
  const seenHeaders: Array<Record<string, string>> = []
  stubFetch(t, async (_input, init) => {
    seenHeaders.push({ ...(init?.headers as Record<string, string>) })
    return new Response('{"value":42}', { status: 200 })
  })

  const withoutBody = await httpJson<{ value: number }>(
    'https://example.test/a',
  )
  assert.deepEqual(withoutBody, { value: 42 })
  assert.equal(seenHeaders[0]!['Accept'], 'application/json')
  assert.equal(seenHeaders[0]!['Content-Type'], undefined)

  const withBody = await httpJson<{ value: number }>('https://example.test/b', {
    body: '{"q":1}',
    headers: { 'X-Extra': '1' },
    method: 'POST',
  })
  assert.deepEqual(withBody, { value: 42 })
  assert.equal(seenHeaders[1]!['Content-Type'], 'application/json')
  assert.equal(seenHeaders[1]!['X-Extra'], '1')

  // Invalid JSON throws wrapped parse error.
  stubFetch(t, async () => new Response('{bad json', { status: 200 }))
  await assert.rejects(
    () => httpJson('https://example.test/bad-json'),
    /Failed to parse JSON response/,
  )

  // Non-OK HTTP status with statusText and without statusText.
  stubFetch(t, async () => {
    return new Response('nope', { status: 503, statusText: 'Unavailable' })
  })
  await assert.rejects(
    () => httpJson('https://example.test/err1'),
    /HTTP 503: Unavailable/,
  )

  stubFetch(t, async () => {
    return new Response('nope', { status: 404, statusText: '' })
  })
  await assert.rejects(
    () => httpJson('https://example.test/err2'),
    /HTTP 404: No status message/,
  )
})

test('httpText sets headers, decodes text, and throws on HTTP error', async t => {
  const seenHeaders: Array<Record<string, string>> = []
  stubFetch(t, async (_input, init) => {
    seenHeaders.push({ ...(init?.headers as Record<string, string>) })
    return new Response('plain body', { status: 200 })
  })

  const withoutBody = await httpText('https://example.test/t1')
  assert.equal(withoutBody, 'plain body')
  assert.equal(seenHeaders[0]!['Accept'], 'text/plain')
  assert.equal(seenHeaders[0]!['Content-Type'], undefined)

  const withBody = await httpText('https://example.test/t2', {
    body: 'hello',
    headers: { Accept: 'application/xml' },
    method: 'POST',
  })
  assert.equal(withBody, 'plain body')
  assert.equal(seenHeaders[1]!['Accept'], 'application/xml')
  assert.equal(seenHeaders[1]!['Content-Type'], 'text/plain')

  stubFetch(t, async () => {
    return new Response('forbidden', { status: 403, statusText: 'Forbidden' })
  })
  await assert.rejects(
    () => httpText('https://example.test/t3'),
    /HTTP 403: Forbidden/,
  )
})
