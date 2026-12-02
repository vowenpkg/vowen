import assert from 'node:assert/strict'
import test from 'node:test'

import { selectReaderWebSources } from '../../../../../../.vowen/scripts/ai/bounded-reader/web/sources.mts'
import type { WebResponse } from '../../../../../../.vowen/scripts/ai/bounded-reader/web/http.mts'

type MockRoute = WebResponse | Error | ((url: string) => WebResponse)

function makeResponse(
  url: string,
  overrides: Partial<WebResponse> = {},
): WebResponse {
  return {
    url,
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
    body: '# Title\n\nBody text.',
    retrievedAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  }
}

function createFetchMock(
  routes: Record<string, MockRoute | MockRoute[]>,
  calls?: string[],
) {
  const counts = new Map<string, number>()
  return async (rawUrl: string): Promise<WebResponse> => {
    calls?.push(rawUrl)
    const entry = routes[rawUrl]
    if (!entry) {
      return makeResponse(rawUrl, { status: 404, body: 'not found' })
    }
    const item = Array.isArray(entry)
      ? entry[Math.min(counts.get(rawUrl) ?? 0, Math.max(0, entry.length - 1))]!
      : entry
    counts.set(rawUrl, (counts.get(rawUrl) ?? 0) + 1)
    if (item instanceof Error) {
      throw item
    }
    return typeof item === 'function' ? item(rawUrl) : item
  }
}

function hasErrorCode(err: unknown, code: string): boolean {
  return (
    err instanceof Error &&
    'code' in err &&
    (err as Error & { code: string }).code === code
  )
}

test('selectReaderWebSources validates input url count and question bounds', async () => {
  const noopFetch = createFetchMock({})

  for (const badInput of [
    { urls: [], question: 'What is this?' },
    {
      urls: [
        'https://example.com/1',
        'https://example.com/2',
        'https://example.com/3',
        'https://example.com/4',
        'https://example.com/5',
      ],
      question: 'Too many URLs',
    },
    { urls: ['https://example.com/1'], question: '   ' },
    { urls: ['https://example.com/1'], question: 'q'.repeat(8193) },
  ]) {
    await assert.rejects(
      () => selectReaderWebSources(badInput, { fetch: noopFetch }),
      err => hasErrorCode(err, 'READER_WEB_INPUT'),
    )
  }

  // Default options path rejects invalid URL before issuing any network request.
  await assert.rejects(
    () =>
      selectReaderWebSources({
        urls: ['https://127.0.0.1/blocked'],
        question: 'local rejected',
      }),
    err =>
      err instanceof Error &&
      'code' in err &&
      (err as Error & { code: string }).code === 'READER_ADDRESS_REJECTED',
  )
})

test('selectReaderWebSources handles robots policies, redirects, and caching directives', async () => {
  const calls: string[] = []
  const fetch = createFetchMock(
    {
      'https://example.com/robots.txt': makeResponse(
        'https://example.com/robots.txt',
        {
          status: 301,
          headers: { location: '/robots-v2.txt' },
        },
      ),
      'https://example.com/robots-v2.txt': makeResponse(
        'https://example.com/robots-v2.txt',
        {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
          body: 'User-agent: *\nDisallow: /blocked',
        },
      ),
      'https://example.com/start': makeResponse('https://example.com/start', {
        status: 302,
        headers: { location: '/final' },
      }),
      'https://example.com/final': makeResponse('https://example.com/final', {
        status: 200,
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'cache-control': 'no-store',
          etag: '"v1"',
          'last-modified': 'Sat, 28 Nov 2026 00:00:00 GMT',
        },
        body: '# Final Doc\n\nContent here.',
      }),
      'https://example.com/dup': makeResponse('https://example.com/dup', {
        status: 307,
        headers: { location: '/final' },
      }),
      'https://other.example/robots.txt': makeResponse(
        'https://other.example/robots.txt',
        { status: 410, body: 'gone' },
      ),
      'https://other.example/page': makeResponse('https://other.example/page', {
        status: 200,
        headers: {
          'content-type': 'text/plain',
          vary: 'Accept-Encoding, *',
        },
        body: 'Other content.',
      }),
    },
    calls,
  )

  const selection = await selectReaderWebSources(
    {
      urls: [
        'https://example.com/start',
        'https://example.com/dup',
        'https://other.example/page',
      ],
      question: 'What is in final doc?',
    },
    { fetch },
  )

  assert.equal(selection.cacheable, false)
  assert.equal(selection.sources.length, 2)
  assert.equal(selection.documents[0]?.url, 'https://example.com/final')
  assert.equal(selection.documents[0]?.etag, '"v1"')
  assert.equal(selection.documents[1]?.url, 'https://other.example/page')
  // /robots.txt for example.com was cached after the first fetch.
  assert.equal(
    calls.filter(u => u === 'https://example.com/robots.txt').length,
    1,
  )

  // Disallowed by robots.txt
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/blocked'], question: 'blocked?' },
        { fetch },
      ),
    err => hasErrorCode(err, 'READER_WEB_ROBOTS'),
  )
})

test('selectReaderWebSources rejects unchecked redirects, bad robots, redirect loops, HTTP errors, and AI opt-out', async () => {
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/page'], question: 'check' },
        {
          fetch: createFetchMock({
            'https://example.com/robots.txt': makeResponse(
              'https://example.com/other-url',
            ),
          }),
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_REDIRECT'),
  )

  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/page'], question: 'check' },
        {
          fetch: createFetchMock({
            'https://example.com/robots.txt': makeResponse(
              'https://example.com/robots.txt',
              { status: 301, headers: {} },
            ),
          }),
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_REDIRECT'),
  )

  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/page'], question: 'check' },
        {
          fetch: createFetchMock({
            'https://example.com/robots.txt': makeResponse(
              'https://example.com/robots.txt',
              {
                status: 200,
                headers: { 'content-type': 'text/html' },
                body: '<html></html>',
              },
            ),
          }),
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_ROBOTS'),
  )

  // Robots redirect loop (>5 hops)
  const loopRoutes: Record<string, MockRoute> = {}
  for (let i = 0; i <= 6; i += 1) {
    const cur = i === 0 ? '/robots.txt' : `/r${i}.txt`
    loopRoutes[`https://example.com${cur}`] = makeResponse(
      `https://example.com${cur}`,
      { status: 302, headers: { location: `/r${i + 1}.txt` } },
    )
  }
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/page'], question: 'check' },
        { fetch: createFetchMock(loopRoutes) },
      ),
    err => hasErrorCode(err, 'READER_WEB_REDIRECT'),
  )

  // Document redirect loop (>5 hops)
  const docLoopRoutes: Record<string, MockRoute> = {
    'https://example.com/robots.txt': makeResponse(
      'https://example.com/robots.txt',
      { status: 404 },
    ),
  }
  for (let i = 0; i <= 6; i += 1) {
    const cur = `/p${i}`
    docLoopRoutes[`https://example.com${cur}`] = makeResponse(
      `https://example.com${cur}`,
      { status: 308, headers: { location: `/p${i + 1}` } },
    )
  }
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/p0'], question: 'check' },
        { fetch: createFetchMock(docLoopRoutes) },
      ),
    err => hasErrorCode(err, 'READER_WEB_REDIRECT'),
  )

  // Non-200 document status
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/missing'], question: 'check' },
        {
          fetch: createFetchMock({
            'https://example.com/robots.txt': makeResponse(
              'https://example.com/robots.txt',
              { status: 404 },
            ),
            'https://example.com/missing': makeResponse(
              'https://example.com/missing',
              { status: 503, body: 'unavailable' },
            ),
          }),
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_HTTP'),
  )

  // Content-Signal ai-input=no
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/opted-out'], question: 'check' },
        {
          fetch: createFetchMock({
            'https://example.com/robots.txt': makeResponse(
              'https://example.com/robots.txt',
              { status: 404 },
            ),
            'https://example.com/opted-out': makeResponse(
              'https://example.com/opted-out',
              {
                status: 200,
                headers: {
                  'content-type': 'text/plain',
                  'content-signal': 'search=yes, ai-input=no',
                },
                body: 'Private text',
              },
            ),
          }),
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_POLICY'),
  )

  // Missing content-type header falls back to '' and fails MIME check
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/no-mime'], question: 'check' },
        {
          fetch: createFetchMock({
            'https://example.com/robots.txt': makeResponse(
              'https://example.com/robots.txt',
              { status: 404 },
            ),
            'https://example.com/no-mime': makeResponse(
              'https://example.com/no-mime',
              { status: 200, headers: {}, body: 'hi' },
            ),
          }),
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_MIME'),
  )
})

test('selectReaderWebSources handles markdown alternates, oversized payloads, and request budget/abort', async t => {
  // Markdown alternate succeeds and preserves indexUrl; second URL has unavailable markdown alternate.
  const altResult = await selectReaderWebSources(
    {
      urls: ['https://example.com/html-ok', 'https://example.com/html-fail'],
      question: 'Explain markdown alternates',
    },
    {
      fetch: createFetchMock({
        'https://example.com/robots.txt': makeResponse(
          'https://example.com/robots.txt',
          { status: 404 },
        ),
        'https://example.com/html-ok': makeResponse(
          'https://example.com/html-ok',
          {
            status: 200,
            headers: {
              'content-type': 'text/html',
              link: '</html-ok.md>; rel="alternate"; type="text/markdown", </llms.txt>; rel="describedby"',
            },
            body: '<html><body><main><p>HTML fallback</p></main></body></html>',
          },
        ),
        'https://example.com/html-ok.md': makeResponse(
          'https://example.com/html-ok.md',
          {
            status: 200,
            headers: { 'content-type': 'text/markdown' },
            body: '# Markdown Version\n\nClean text.',
          },
        ),
        'https://example.com/html-fail': makeResponse(
          'https://example.com/html-fail',
          {
            status: 200,
            headers: {
              'content-type': 'text/html',
              link: '</wrong-mime.md>; rel="alternate"; type="text/markdown"',
            },
            body: '<html><body><main><p>Kept HTML</p></main></body></html>',
          },
        ),
        'https://example.com/wrong-mime.md': makeResponse(
          'https://example.com/wrong-mime.md',
          {
            status: 200,
            headers: { 'content-type': 'text/html' },
            body: '<html><body>Not markdown</body></html>',
          },
        ),
      }),
    },
  )

  assert.equal(altResult.cacheable, true)
  assert.equal(altResult.sources[0]?.path, 'https://example.com/html-ok.md')
  assert.equal(altResult.sources[1]?.path, 'https://example.com/html-fail')
  assert.match(
    altResult.limitations.join('\n'),
    /Markdown alternative unavailable/,
  )

  // Oversized source payload (> READER_MAX_INPUT_BYTES - 16_384)
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/huge'], question: 'too big?' },
        {
          fetch: createFetchMock({
            'https://example.com/robots.txt': makeResponse(
              'https://example.com/robots.txt',
              { status: 404 },
            ),
            'https://example.com/huge': makeResponse(
              'https://example.com/huge',
              {
                status: 200,
                headers: { 'content-type': 'text/plain' },
                body: 'x'.repeat(250_000),
              },
            ),
          }),
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_BUDGET'),
  )

  // Request budget exceeded (>24 requests)
  const budgetRoutes: Record<string, MockRoute> = {
    'https://example.com/robots.txt': makeResponse(
      'https://example.com/robots.txt',
      { status: 404 },
    ),
    'https://example.com/': makeResponse('https://example.com/', {
      status: 200,
      headers: { 'content-type': 'text/plain' },
      body: '# Root',
    }),
    'https://example.com/llms.txt': makeResponse(
      'https://example.com/llms.txt',
      {
        status: 200,
        headers: { 'content-type': 'text/markdown' },
        body: [
          '# Index',
          '- [Alpha guide](https://example.com/a1)',
          '- [Alpha two](https://example.com/a2)',
          '- [Alpha three](https://example.com/a3)',
        ].join('\n'),
      },
    ),
  }
  for (const name of ['a1', 'a2', 'a3']) {
    for (let h = 0; h < 5; h += 1) {
      const path = h === 0 ? `/${name}` : `/${name}-${h}`
      budgetRoutes[`https://example.com${path}`] = makeResponse(
        `https://example.com${path}`,
        { status: 302, headers: { location: `/${name}-${h + 1}` } },
      )
    }
  }
  const budgetRes = await selectReaderWebSources(
    { urls: ['https://example.com/'], question: 'Alpha guide' },
    { fetch: createFetchMock(budgetRoutes) },
  )
  assert.match(
    budgetRes.limitations.join('\n'),
    /Discovered document unavailable/,
  )

  // Verify direct >24 request rejection at top-level selectWebDocument
  const directBudgetRoutes: Record<string, MockRoute> = {
    'https://example.com/robots.txt': makeResponse(
      'https://example.com/robots.txt',
      { status: 302, headers: { location: '/r1.txt' } },
    ),
    'https://example.com/r1.txt': makeResponse('https://example.com/r1.txt', {
      status: 302,
      headers: { location: '/r2.txt' },
    }),
    'https://example.com/r2.txt': makeResponse('https://example.com/r2.txt', {
      status: 302,
      headers: { location: '/r3.txt' },
    }),
    'https://example.com/r3.txt': makeResponse('https://example.com/r3.txt', {
      status: 302,
      headers: { location: '/r4.txt' },
    }),
    'https://example.com/r4.txt': makeResponse('https://example.com/r4.txt', {
      status: 302,
      headers: { location: '/r5.txt' },
    }),
    'https://example.com/r5.txt': makeResponse('https://example.com/r5.txt', {
      status: 404,
    }),
  }
  for (let u = 1; u <= 4; u += 1) {
    for (let h = 0; h < 5; h += 1) {
      const p = h === 0 ? `/u${u}` : `/u${u}-${h}`
      directBudgetRoutes[`https://example.com${p}`] = makeResponse(
        `https://example.com${p}`,
        { status: 302, headers: { location: `/u${u}-${h + 1}` } },
      )
    }
    directBudgetRoutes[`https://example.com/u${u}-5`] = makeResponse(
      `https://example.com/u${u}-5`,
      { status: 200, headers: { 'content-type': 'text/plain' }, body: `u${u}` },
    )
  }
  await assert.rejects(
    () =>
      selectReaderWebSources(
        {
          urls: [
            'https://example.com/u1',
            'https://example.com/u2',
            'https://example.com/u3',
            'https://example.com/u4',
          ],
          question: 'Hit request budget',
        },
        { fetch: createFetchMock(directBudgetRoutes) },
      ),
    err => hasErrorCode(err, 'READER_WEB_BUDGET'),
  )

  // Aborted deadline signal
  const controller = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  await assert.rejects(
    () =>
      selectReaderWebSources(
        { urls: ['https://example.com/page'], question: 'aborted?' },
        {
          fetch: async () => {
            controller.abort()
            return makeResponse('https://example.com/robots.txt', {
              status: 404,
            })
          },
        },
      ),
    err => hasErrorCode(err, 'READER_WEB_BUDGET'),
  )
})

test('selectReaderWebSources discovers llms.txt indexes, filters same-origin, and reports missing/omitted links', async () => {
  const missingIndex = await selectReaderWebSources(
    {
      urls: ['https://example.com/docs/intro'],
      question: 'Find docs',
      discover: true,
    },
    {
      fetch: createFetchMock({
        'https://example.com/robots.txt': makeResponse(
          'https://example.com/robots.txt',
          { status: 404 },
        ),
        'https://example.com/docs/intro': makeResponse(
          'https://example.com/docs/intro',
          { status: 200, body: '# Intro\n\nWelcome.' },
        ),
      }),
    },
  )
  assert.match(missingIndex.limitations.join('\n'), /No llms\.txt index found/)

  // Direct /llms.txt input with cross-origin link, failing link, and omitted links
  const llmsDirect = await selectReaderWebSources(
    {
      urls: ['https://example.com/llms.txt'],
      question: 'guide alpha',
    },
    {
      fetch: createFetchMock({
        'https://example.com/robots.txt': makeResponse(
          'https://example.com/robots.txt',
          { status: 404 },
        ),
        'https://example.com/llms.txt': makeResponse(
          'https://example.com/llms.txt',
          {
            status: 200,
            headers: { 'content-type': 'text/markdown' },
            body: [
              '# Docs Index',
              '- [Alpha Guide](https://example.com/guide-alpha)',
              '- [Broken Guide](https://example.com/guide-broken)',
              '- [Cross Origin Alpha](https://other.example/guide-alpha)',
              '- [Beta Reference](https://example.com/beta)',
            ].join('\n'),
          },
        ),
        'https://example.com/guide-alpha': makeResponse(
          'https://example.com/guide-alpha',
          { status: 200, body: 'Alpha content.' },
        ),
        'https://example.com/guide-broken': makeResponse(
          'https://example.com/guide-broken',
          { status: 404, body: 'missing' },
        ),
      }),
    },
  )
  assert.equal(llmsDirect.sources.length, 2)
  assert.match(
    llmsDirect.limitations.join('\n'),
    /Discovered document unavailable: https:\/\/example\.com\/guide-broken/,
  )
  assert.match(
    llmsDirect.limitations.join('\n'),
    /2 index links were not selected from https:\/\/example\.com\/llms\.txt/,
  )

  // Explicit indexUrl via Link header (describedby)
  const described = await selectReaderWebSources(
    {
      urls: ['https://example.com/docs/page'],
      question: 'alpha guide',
      discover: true,
    },
    {
      fetch: createFetchMock({
        'https://example.com/robots.txt': makeResponse(
          'https://example.com/robots.txt',
          { status: 404 },
        ),
        'https://example.com/docs/page': makeResponse(
          'https://example.com/docs/page',
          {
            status: 200,
            headers: {
              'content-type': 'text/plain',
              link: '</docs/llms.txt>; rel="describedby"',
            },
            body: 'Page body.',
          },
        ),
        'https://example.com/docs/llms.txt': makeResponse(
          'https://example.com/docs/llms.txt',
          {
            status: 200,
            headers: { 'content-type': 'text/plain' },
            body: '# Scoped\n- [Alpha Guide](https://example.com/docs/alpha)',
          },
        ),
        'https://example.com/docs/alpha': makeResponse(
          'https://example.com/docs/alpha',
          { status: 200, body: 'Alpha doc.' },
        ),
      }),
    },
  )
  assert.equal(described.sources.length, 2)
})
