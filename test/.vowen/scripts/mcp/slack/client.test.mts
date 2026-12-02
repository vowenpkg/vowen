import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  SlackEnvelope,
  SlackMessage,
  SlackTransport,
} from '../../../../../.vowen/scripts/mcp/slack/client.mts'
import { SlackApiError } from '../../../../../.vowen/scripts/mcp/slack/errors.mts'

interface HttpJsonCall {
  url: string
  options: Record<string, unknown> | undefined
}

const HTTP_MOCK_KEY = Symbol.for('vowen.test.slackClientHttpMocks')
const httpMockState: {
  calls: HttpJsonCall[]
  handler: (
    url: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<SlackEnvelope>
} = {
  calls: [],
  handler: async () => ({ ok: true }),
}
;(globalThis as Record<PropertyKey, unknown>)[HTTP_MOCK_KEY] = httpMockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:slack-client-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.slackClientHttpMocks')]
          export async function httpJson(url, options) {
            state.calls.push({ url, options })
            return await state.handler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/slack/client.mts') &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:slack-client-http' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  assertOk,
  explainSlackError,
  httpTransport,
  postMessage,
  postTransport,
  readChannel,
  readThread,
  resolveUserName,
  resolveUserNames,
  searchMessages,
} = await import('../../../../../.vowen/scripts/mcp/slack/client.mts')

test.after(() => hooks.deregister())

test('httpTransport and postTransport shape requests with auth headers and signal', async t => {
  t.after(() => {
    httpMockState.calls = []
    httpMockState.handler = async () => ({ ok: true })
  })

  const controller = new AbortController()
  httpMockState.calls = []
  httpMockState.handler = async () => ({
    messages: [{ text: 'hi', ts: '1.1', user: 'U1' }],
    ok: true,
  })

  const getRes = await httpTransport(
    'conversations.history',
    { channel: 'C123', limit: '10' },
    'xoxp-get',
    { signal: controller.signal },
  )
  assert.equal(getRes.ok, true)
  assert.equal(httpMockState.calls.length, 1)
  assert.equal(
    httpMockState.calls[0]?.url,
    'https://slack.com/api/conversations.history?channel=C123&limit=10',
  )
  assert.deepEqual(httpMockState.calls[0]?.options, {
    headers: { Authorization: 'Bearer xoxp-get' },
    signal: controller.signal,
    timeout: 15_000,
  })

  httpMockState.calls = []
  const postRes = await postTransport(
    'chat.postMessage',
    { channel: 'C123', text: 'hello' },
    'xoxp-post',
  )
  assert.equal(postRes.ok, true)
  assert.equal(httpMockState.calls.length, 1)
  assert.equal(
    httpMockState.calls[0]?.url,
    'https://slack.com/api/chat.postMessage',
  )
  assert.deepEqual(httpMockState.calls[0]?.options, {
    body: JSON.stringify({ channel: 'C123', text: 'hello' }),
    headers: {
      Authorization: 'Bearer xoxp-post',
      'Content-Type': 'application/json; charset=utf-8',
    },
    method: 'POST',
    signal: undefined,
    timeout: 15_000,
  })
})

test('assertOk and explainSlackError handle success and Slack error envelopes', () => {
  assert.doesNotThrow(() => assertOk({ ok: true }, 'users.info'))

  assert.equal(
    explainSlackError(
      { error: 'missing_scope', needed: 'channels:read', ok: false },
      'conversations.history',
    ),
    'slack conversations.history failed: missing_scope (needs channels:read)\n  Fix: Ask the app administrator to grant the reported User Token Scope. Hosted authentication does not change the local token scope.',
  )

  assert.throws(
    () => assertOk({ ok: false }, 'search.messages'),
    error =>
      error instanceof SlackApiError &&
      error.code === 'unknown_error' &&
      error.message === 'slack search.messages failed: unknown_error',
  )
})

test('readChannel validates limit, paginates cleanly, and uses default httpTransport', async t => {
  t.after(() => {
    httpMockState.calls = []
    httpMockState.handler = async () => ({ ok: true })
  })

  await assert.rejects(() => readChannel('tok', 'C1', 0), RangeError)
  await assert.rejects(() => readChannel('tok', 'C1', 1001), RangeError)

  const seen: Array<{ method: string; params: Record<string, string> }> = []
  const pages: SlackEnvelope[] = [
    {
      messages: [{ text: 'm1', ts: '1.1' }],
      ok: true,
      response_metadata: { next_cursor: ' c1 ' },
    },
    {
      messages: [
        { text: 'm2', ts: '1.2' },
        { text: 'm3', ts: '1.3' },
      ],
      ok: true,
      response_metadata: { next_cursor: 'c2' },
    },
  ]
  const transport: SlackTransport = async (method, params) => {
    seen.push({ method, params })
    return pages.shift()!
  }

  const msgs = await readChannel('tok', 'C1', 2, { transport })
  assert.deepEqual(msgs, [
    { text: 'm1', ts: '1.1' },
    { text: 'm2', ts: '1.2' },
  ])
  assert.deepEqual(seen, [
    { method: 'conversations.history', params: { channel: 'C1', limit: '2' } },
    {
      method: 'conversations.history',
      params: { channel: 'C1', cursor: 'c1', limit: '1' },
    },
  ])

  httpMockState.handler = async () => ({ ok: true })
  const empty = await readChannel('tok', 'C1', 5)
  assert.deepEqual(empty, [])
})

test('readThread handles pagination guards, invalid messages, and complete overflow', async () => {
  const validMsgs = await readThread('tok', 'C1', '1.0', {
    transport: async () => ({
      messages: [{ text: 'root', ts: '1.0', user: 'U1' }],
      ok: true,
    }),
  })
  assert.equal(validMsgs.length, 1)

  await assert.rejects(
    () =>
      readThread('tok', 'C1', '1.0', {
        transport: async () => ({
          messages: 'not-an-array' as unknown as SlackMessage[],
          ok: true,
        }),
      }),
    TypeError,
  )

  await assert.rejects(
    () =>
      readThread('tok', 'C1', '1.0', {
        transport: async () => ({
          has_more: true,
          messages: [],
          ok: true,
        }),
      }),
    /omitted the continuation cursor/,
  )

  let dupPage = 0
  await assert.rejects(
    () =>
      readThread('tok', 'C1', '1.0', {
        transport: async () => {
          dupPage += 1
          return {
            messages: [{ text: `m${dupPage}`, ts: `1.${dupPage}` }],
            ok: true,
            response_metadata: { next_cursor: 'same-cursor' },
          }
        },
      }),
    /bounded request limit/,
  )

  let overflowPage = 0
  await assert.rejects(
    () =>
      readThread('tok', 'C1', '1.0', {
        transport: async () => {
          overflowPage += 1
          return {
            messages: [{ text: `m${overflowPage}`, ts: `1.${overflowPage}` }],
            ok: true,
            response_metadata: { next_cursor: `cursor-${overflowPage}` },
          }
        },
      }),
    /bounded request limit/,
  )

  let completePage = 0
  await assert.rejects(
    () =>
      readThread('tok', 'C1', '1.0', {
        transport: async () => {
          completePage += 1
          return {
            messages: Array.from({ length: 100 }, (_, i) => ({
              text: `m-${completePage}-${i}`,
              ts: `${completePage}.${i}`,
            })),
            ok: true,
            response_metadata: { next_cursor: `next-${completePage}` },
          }
        },
      }),
    /bounded request limit/,
  )
})

test('searchMessages validates count, passes parameters, and checks ok/abort', async t => {
  t.after(() => {
    httpMockState.calls = []
    httpMockState.handler = async () => ({ ok: true })
  })

  await assert.rejects(() => searchMessages('tok', 'hello', 0), RangeError)
  await assert.rejects(() => searchMessages('tok', 'hello', 101), RangeError)

  const aborted = new AbortController()
  aborted.abort(new Error('cancelled'))
  await assert.rejects(
    () => searchMessages('tok', 'hello', 5, { signal: aborted.signal }),
    /cancelled/,
  )

  httpMockState.handler = async () => ({ ok: true })
  const res = await searchMessages('tok', 'deploy', 10)
  assert.equal(res.ok, true)
  assert.match(
    httpMockState.calls[0]?.url ?? '',
    /\/search\.messages\?query=deploy&count=10$/,
  )

  await assert.rejects(
    () =>
      searchMessages('tok', 'deploy', 10, {
        transport: async () => ({ error: 'not_authed', ok: false }),
      }),
    SlackApiError,
  )
})

test('resolveUserName and resolveUserNames handle profiles, fallbacks, concurrency, and abort', async t => {
  t.after(() => {
    httpMockState.calls = []
    httpMockState.handler = async () => ({ ok: true })
  })

  httpMockState.handler = async () => ({
    ok: true,
    user: { profile: { display_name: 'Alice' } },
  })
  assert.equal(await resolveUserName('tok', 'U1'), 'Alice')

  assert.equal(
    await resolveUserName('tok', 'U2', {
      transport: async () => ({
        ok: true,
        user: { profile: { display_name: '' } },
      }),
    }),
    'U2',
  )
  assert.equal(
    await resolveUserName('tok', 'U3', {
      transport: async () => ({ error: 'user_not_found', ok: false }),
    }),
    'U3',
  )
  assert.equal(
    await resolveUserName('tok', 'U4', {
      transport: async () => {
        throw new Error('network glitch')
      },
    }),
    'U4',
  )

  const abortMidCall = new AbortController()
  await assert.rejects(
    () =>
      resolveUserName('tok', 'U5', {
        signal: abortMidCall.signal,
        transport: async () => {
          abortMidCall.abort(new Error('mid-call abort'))
          throw new Error('ignored')
        },
      }),
    /mid-call abort/,
  )

  const empty = await resolveUserNames('tok', [])
  assert.equal(empty.size, 0)

  const ids = Array.from({ length: 12 }, (_, i) => `U${i}`)
  const map = await resolveUserNames('tok', [...ids, 'U0', 'U1'], {
    transport: async (_m, params) => ({
      ok: true,
      user: { profile: { display_name: `name-${params['user']}` } },
    }),
  })
  assert.equal(map.size, 12)
  assert.equal(map.get('U0'), 'name-U0')
  assert.equal(map.get('U11'), 'name-U11')

  const abortBatch = new AbortController()
  await assert.rejects(
    () =>
      resolveUserNames('tok', ['U1', 'U2'], {
        signal: abortBatch.signal,
        transport: async () => {
          abortBatch.abort(new Error('batch aborted'))
          return { ok: true }
        },
      }),
    /batch aborted/,
  )
})

test('postMessage sends optional thread_ts, uses default postTransport, and asserts ok', async t => {
  t.after(() => {
    httpMockState.calls = []
    httpMockState.handler = async () => ({ ok: true })
  })

  httpMockState.handler = async () => ({ ok: true })
  const res = await postMessage('tok', 'C1', 'hello world')
  assert.equal(res.ok, true)
  assert.equal(
    httpMockState.calls[0]?.url,
    'https://slack.com/api/chat.postMessage',
  )
  assert.equal(
    httpMockState.calls[0]?.options?.['body'],
    JSON.stringify({ channel: 'C1', text: 'hello world' }),
  )

  const calls: Array<Record<string, string>> = []
  await postMessage('tok', 'C1', 'reply', {
    threadTs: '1700000000.000100',
    transport: async (_method, params) => {
      calls.push(params)
      return { ok: true }
    },
  })
  assert.deepEqual(calls, [
    { channel: 'C1', text: 'reply', thread_ts: '1700000000.000100' },
  ])

  await assert.rejects(
    () =>
      postMessage('tok', 'C1', 'fail', {
        transport: async () => ({ error: 'not_in_channel', ok: false }),
      }),
    SlackApiError,
  )
})
