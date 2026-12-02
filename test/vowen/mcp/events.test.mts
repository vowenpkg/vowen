import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { handler, serve } from '../../../src/vowen/mcp/server.mts'
import {
  DEFAULT_NEXT_POLL_MS,
  EVENTS,
  EVENTS_EXTENSION_ID,
  EVENTS_LIST_METHOD,
  EVENTS_POLL_METHOD,
  eventsCapability,
  eventsHandler,
} from '../../../src/vowen/mcp/events.mts'
import { stateStore } from '../../../src/vowen/mcp/state.mts'

test('MCP server advertises skills and events extensions in discovery and initialize', async () => {
  const handle = handler({ call: () => ({}) })
  const discovery = await handle({
    jsonrpc: '2.0',
    id: 'disc',
    method: 'server/discover',
  })
  assert.deepEqual(discovery.result.capabilities.extensions, {
    'io.modelcontextprotocol/skills': {},
    [EVENTS_EXTENSION_ID]: { deliveryModes: ['poll'] },
  })
  const init = await handle({
    jsonrpc: '2.0',
    id: 'init',
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', clientInfo: {}, capabilities: {} },
  })
  assert.deepEqual(init.result.capabilities.extensions, {
    'io.modelcontextprotocol/skills': {},
    [EVENTS_EXTENSION_ID]: { deliveryModes: ['poll'] },
  })
  assert.deepEqual(eventsCapability(), {
    extensions: { [EVENTS_EXTENSION_ID]: { deliveryModes: ['poll'] } },
  })
})

test('events/list returns snippet_usage definition with 2026-07-28 cache metadata', async () => {
  const handle = handler({ call: () => ({}) })
  const res = await handle({
    jsonrpc: '2.0',
    id: 1,
    method: EVENTS_LIST_METHOD,
    params: {
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
    },
  })
  assert.deepEqual(res.result.events, EVENTS)
  assert.equal(res.result.ttlMs, 300_000)
  assert.equal(res.result.cacheScope, 'public')
})

test('eventsHandler handles unknown methods, unknown events, cursors, filters, and limits', () => {
  const events = [
    { eventId: 'e1', id: 'snip-a', kind: 'suggested', at: 1000, order: '1' },
    { eventId: 'e2', id: 'snip-b', kind: 'copied', at: 2000, order: '2' },
    { eventId: 'e3', id: 'snip-a', kind: 'copied', at: 2000, order: '3' },
    { eventId: 'e4', id: 'snip-a', kind: 'archived', at: 3000 },
  ]
  const handle = eventsHandler(() => events)
  assert.equal(handle('other/method'), undefined)
  assert.equal(handle(EVENTS_POLL_METHOD, { name: 'unknown' }), null)
  assert.equal(
    handle(EVENTS_POLL_METHOD, { name: 'snippet_usage', cursor: 123 }),
    null,
  )

  const emptyHandle = eventsHandler()
  assert.deepEqual(emptyHandle(EVENTS_POLL_METHOD, { name: 'snippet_usage' }), {
    events: [],
    cursor: null,
    nextPollMs: DEFAULT_NEXT_POLL_MS,
  })

  // null cursor starts from now and returns the latest cursor
  const initial = handle(EVENTS_POLL_METHOD, {
    name: 'snippet_usage',
    cursor: null,
  })
  assert.deepEqual(initial, {
    events: [],
    cursor: '3000:0:e4',
    nextPollMs: DEFAULT_NEXT_POLL_MS,
  })

  // resume from first event cursor with limit=1
  const page1 = handle(EVENTS_POLL_METHOD, {
    name: 'snippet_usage',
    cursor: '1000:1:e1',
    limit: 1,
  })
  assert.equal(page1.events.length, 1)
  assert.equal(page1.events[0].eventId, 'e2')
  assert.equal(page1.cursor, '2000:2:e2')

  // resume from deleted/missing cursor falls back to (at, order) comparison
  const fallback = handle(EVENTS_POLL_METHOD, {
    name: 'snippet_usage',
    cursor: '2000:2:missing',
    arguments: { id: 'snip-a', kind: 'copied' },
  })
  assert.equal(fallback.events.length, 1)
  assert.equal(fallback.events[0].eventId, 'e3')

  // unparseable cursor formats return all matching events
  for (const badCursor of ['no-colon', 'nan:1', '1000:not-bigint']) {
    const res = handle(EVENTS_POLL_METHOD, {
      name: 'snippet_usage',
      cursor: badCursor,
      limit: 1,
    })
    assert.equal(res.events[0].eventId, 'e1')
  }

  // no new events preserves passed cursor
  const caughtUp = handle(EVENTS_POLL_METHOD, {
    name: 'snippet_usage',
    cursor: '3000:0:e4',
  })
  assert.deepEqual(caughtUp, {
    events: [],
    cursor: '3000:0:e4',
    nextPollMs: DEFAULT_NEXT_POLL_MS,
  })
})

test('events/poll works end-to-end with stateStore and serve()', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-events-'))
  try {
    const store = stateStore(home, () => 1_700_000_000_000)
    store.record('snip-1', 'suggested', 'evt-1')

    const requests = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: EVENTS_POLL_METHOD,
        params: {
          name: 'snippet_usage',
          cursor: '0:0:start',
          _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: EVENTS_POLL_METHOD,
        params: {
          name: 'nope',
          _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
        },
      },
    ]
    const input = Readable.from([
      requests.map(r => JSON.stringify(r)).join('\n') + '\n',
    ])
    const chunks: string[] = []
    const output = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString())
        callback()
      },
    })
    await serve({ home, input, output, api: { call: () => ({}) } })
    const responses = chunks
      .join('')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    assert.equal(responses[0].result.events.length, 1)
    assert.equal(responses[0].result.events[0].data.id, 'snip-1')
    assert.equal(responses[1].error.code, -32_602)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
