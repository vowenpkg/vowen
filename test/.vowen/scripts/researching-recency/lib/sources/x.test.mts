import assert from 'node:assert/strict'
import { mock } from 'node:test'
import test from 'node:test'

import {
  buildPayload,
  DEFAULT_DEV_HANDLES,
  extractOutputText,
  normalizeHandles,
  parseResponse,
  resolveKey,
  toSourceItem,
  xAdapter,
} from '../../../../../../.vowen/scripts/researching-recency/lib/sources/x.mts'

function withEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('normalizeHandles strips leading @, trims, deduplicates, drops blanks, and caps at 20', () => {
  const handles = [
    '  @alice ',
    'alice',
    '',
    '   ',
    '@',
    '@@double',
    ...Array.from({ length: 25 }, (_, i) => `user${i}`),
  ]
  const normalized = normalizeHandles(handles)

  assert.equal(normalized.length, 20)
  assert.equal(normalized[0], 'alice')
  assert.equal(normalized[1], '@double')
  assert.equal(normalized[2], 'user0')
  assert.equal(normalized[19], 'user17')
})

test('resolveKey reads XAI_API_KEY from env or returns undefined', t => {
  withEnv(t, { XAI_API_KEY: undefined })
  assert.equal(resolveKey(), undefined)
  assert.equal(xAdapter.isAvailable(), false)

  process.env['XAI_API_KEY'] = ''
  assert.equal(resolveKey(), undefined)
  assert.equal(xAdapter.isAvailable(), false)

  process.env['XAI_API_KEY'] = 'secret-key'
  assert.equal(resolveKey(), 'secret-key')
  assert.equal(xAdapter.isAvailable(), true)
  assert.equal(xAdapter.source, 'x')
})

test('buildPayload handles allowlist, denylist, precedence, and XAI_MODEL override', t => {
  withEnv(t, { XAI_MODEL: undefined })

  const defaultPayload = buildPayload('oxlint', '2026-10-01', '2026-10-31', 5)
  assert.equal(defaultPayload['model'], 'grok-4.3')
  assert.deepEqual(defaultPayload['tools'], [
    {
      type: 'x_search',
      from_date: '2026-10-01',
      to_date: '2026-10-31',
    },
  ])
  const defaultInput = defaultPayload['input'] as Array<{
    role: string
    content: string
  }>
  assert.match(defaultInput[0]!.content, /between 2026-10-01 and 2026-10-31\./)

  process.env['XAI_MODEL'] = 'grok-custom'
  const allowWinsPayload = buildPayload(
    'oxlint',
    '2026-10-01',
    '2026-10-31',
    10,
    {
      allowedHandles: ['@alice', 'bob'],
      excludedHandles: ['@charlie'],
    },
  )
  assert.equal(allowWinsPayload['model'], 'grok-custom')
  assert.deepEqual(allowWinsPayload['tools'], [
    {
      type: 'x_search',
      from_date: '2026-10-01',
      to_date: '2026-10-31',
      allowed_x_handles: ['alice', 'bob'],
    },
  ])
  const scopedInput = allowWinsPayload['input'] as Array<{
    role: string
    content: string
  }>
  assert.match(
    scopedInput[0]!.content,
    /from these accounts only: @alice, @bob\./,
  )

  const excludedPayload = buildPayload(
    'oxlint',
    '2026-10-01',
    '2026-10-31',
    3,
    {
      allowedHandles: ['  '],
      excludedHandles: ['@spammer'],
    },
  )
  assert.deepEqual(excludedPayload['tools'], [
    {
      type: 'x_search',
      from_date: '2026-10-01',
      to_date: '2026-10-31',
      excluded_x_handles: ['spammer'],
    },
  ])
})

test('extractOutputText handles Responses API shapes, chat choices fallback, and invalid shapes', () => {
  assert.equal(extractOutputText(null), '')
  assert.equal(extractOutputText('string'), '')
  assert.equal(extractOutputText({ output: 'direct output' }), 'direct output')

  assert.equal(
    extractOutputText({
      output: [
        null,
        'bad',
        { content: 'not-array' },
        {
          content: [
            null,
            { type: 'reasoning', text: 'ignore' },
            { type: 'output_text', text: 123 },
            { type: 'output_text', text: 'matched-output' },
          ],
        },
      ],
    }),
    'matched-output',
  )

  assert.equal(
    extractOutputText({
      output: [{ content: [{ type: 'other' }] }],
      choices: [{ message: { content: 'from-choices' } }],
    }),
    'from-choices',
  )

  assert.equal(extractOutputText({ output: 42, choices: [] }), '')
  assert.equal(extractOutputText({ choices: [{ message: null }] }), '')
  assert.equal(
    extractOutputText({ choices: [{ message: { content: 99 } }] }),
    '',
  )
})

test('toSourceItem maps XPost fields and defaults missing fields', () => {
  const longText = 'x'.repeat(150)
  const full = toSourceItem({
    url: 'https://x.com/alice/status/1',
    text: longText,
    author: 'alice',
    createdAt: '2026-11-01T12:00:00Z',
    likes: 10,
    reposts: 2,
    replies: 3,
    views: 400,
  })
  assert.deepEqual(full, {
    itemId: 'https://x.com/alice/status/1',
    source: 'x',
    title: 'x'.repeat(120),
    body: longText,
    url: 'https://x.com/alice/status/1',
    author: 'alice',
    container: 'X',
    publishedAt: '2026-11-01T12:00:00Z',
    engagement: {
      likes: 10,
      reposts: 2,
      replies: 3,
      views: 400,
    },
    snippet: longText,
    metadata: {},
  })

  const minimal = toSourceItem({})
  assert.deepEqual(minimal, {
    itemId: '',
    source: 'x',
    title: '',
    body: '',
    url: '',
    author: undefined,
    container: 'X',
    publishedAt: undefined,
    engagement: {
      likes: 0,
      reposts: 0,
      replies: 0,
      views: 0,
    },
    snippet: '',
    metadata: {},
  })
})

test('parseResponse extracts JSON envelope and drops invalid or url-less entries', () => {
  assert.deepEqual(parseResponse('no json here'), [])
  assert.deepEqual(parseResponse('{"items": [invalid}'), [])
  assert.deepEqual(parseResponse('{"items": "not-an-array"}'), [])

  const wrapped = [
    'Here is the JSON:',
    '```json',
    JSON.stringify({
      items: [
        null,
        { text: 'missing url' },
        { url: '', text: 'empty url' },
        {
          url: 'https://x.com/user/status/42',
          text: 'Hello X',
          author: 'user',
          likes: 5,
        },
      ],
    }),
    '```',
  ].join('\n')

  const items = parseResponse(wrapped)
  assert.equal(items.length, 1)
  assert.equal(items[0]?.itemId, 'https://x.com/user/status/42')
  assert.equal(items[0]?.engagement['likes'], 5)
})

test('xAdapter.fetch skips when XAI_API_KEY is unset', async t => {
  withEnv(t, { XAI_API_KEY: undefined })

  const result = await xAdapter.fetch('vitest', {
    days: 7,
    now: Date.UTC(2026, 10, 15),
    perStream: 5,
  })

  assert.deepEqual(result, {
    source: 'x',
    status: 'skipped',
    items: [],
    note: 'set XAI_API_KEY (xAI bearer token) to enable X search',
  })
})

test('xAdapter.fetch posts payload with default handles and parses response', async t => {
  withEnv(t, { XAI_API_KEY: 'test-token', XAI_MODEL: undefined })

  let capturedUrl: string | undefined
  let capturedInit: RequestInit | undefined
  t.after(() => mock.restoreAll())
  mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedInit = init
      return new Response(
        JSON.stringify({
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({
                    items: [
                      {
                        url: 'https://x.com/boshen_c/status/1',
                        text: 'oxlint release',
                        author: 'boshen_c',
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    },
  )

  const result = await xAdapter.fetch('oxlint', {
    days: 10,
    now: Date.UTC(2026, 10, 20),
    perStream: 8,
  })

  assert.equal(capturedUrl, 'https://api.x.ai/v1/responses')
  assert.equal(capturedInit?.method, 'POST')
  assert.equal(
    (capturedInit?.headers as Record<string, string> | undefined)?.[
      'Authorization'
    ],
    'Bearer test-token',
  )
  const sentBody = JSON.parse(String(capturedInit?.body)) as {
    tools: Array<Record<string, unknown>>
  }
  assert.deepEqual(sentBody.tools[0], {
    type: 'x_search',
    from_date: '2026-11-10',
    to_date: '2026-11-20',
    allowed_x_handles: [...DEFAULT_DEV_HANDLES],
  })

  assert.equal(result.status, 'ok')
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.itemId, 'https://x.com/boshen_c/status/1')
})

test('xAdapter.fetch honors plan xHandles without injecting defaults', async t => {
  withEnv(t, { XAI_API_KEY: 'test-token' })

  let sentTools: Array<Record<string, unknown>> = []
  t.after(() => mock.restoreAll())
  mock.method(
    globalThis,
    'fetch',
    async (_input: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as {
        tools: Array<Record<string, unknown>>
      }
      sentTools = parsed.tools
      return new Response(JSON.stringify({ output: '{"items":[]}' }), {
        status: 200,
      })
    },
  )

  const result = await xAdapter.fetch('oxfmt', {
    days: 5,
    now: Date.UTC(2026, 10, 20),
    perStream: 4,
    xHandles: { excluded: ['@bot'] },
  })

  assert.equal(result.status, 'ok')
  assert.deepEqual(result.items, [])
  assert.deepEqual(sentTools[0], {
    type: 'x_search',
    from_date: '2026-11-15',
    to_date: '2026-11-20',
    excluded_x_handles: ['bot'],
  })
})

test('xAdapter.fetch returns error result when HTTP request fails', async t => {
  withEnv(t, { XAI_API_KEY: 'test-token' })

  t.after(() => mock.restoreAll())
  mock.method(globalThis, 'fetch', async () => {
    return new Response('Unauthorized', {
      status: 401,
      statusText: 'Unauthorized',
    })
  })

  const result = await xAdapter.fetch('oxlint', {
    days: 7,
    now: Date.UTC(2026, 10, 20),
    perStream: 5,
  })

  assert.equal(result.source, 'x')
  assert.equal(result.status, 'error')
  assert.deepEqual(result.items, [])
  assert.equal(result.note, 'HTTP 401: Unauthorized')
})
