import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { handler, serve } from '../../../src/vowen/mcp/server.mts'
import { stopDaemon } from '../../../src/vowen/daemon.mts'

test('MCP rejects malformed requests and preserves handshake and tool results', async () => {
  const calls: unknown[][] = []
  const handle = handler({
    call: (...args: unknown[]) => {
      calls.push(args)
      return { answer: 42 }
    },
  })
  for (const input of [
    null,
    [],
    {},
    { jsonrpc: '1.0', method: 'ping' },
    { jsonrpc: '2.0', method: 1 },
    { jsonrpc: '2.0', method: 'ping', id: null },
    { jsonrpc: '2.0', method: 'ping', id: 1.5 },
  ]) {
    assert.equal((await handle(input)).error.code, -32_600)
  }
  assert.equal(
    await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    undefined,
  )
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: -1, method: 'ping' })).id,
    -1,
  )
  for (const params of [
    {},
    { protocolVersion: '2025-11-25' },
    { protocolVersion: '2025-11-25', clientInfo: {} },
  ]) {
    assert.equal(
      (await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params }))
        .error.code,
      -32_602,
    )
  }
  const initialization = {
    jsonrpc: '2.0',
    id: 'start',
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', clientInfo: {}, capabilities: {} },
  }
  assert.equal(
    (await handle(initialization)).result.protocolVersion,
    '2024-11-05',
  )
  assert.equal((await handle(initialization)).error.code, -32_600)
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).error.code,
    -32_000,
  )
  await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: 3, method: 'unknown' })).error.code,
    -32_601,
  )
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call' })).error.code,
    -32_602,
  )
  const result = await handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'usage_stats' },
  })
  assert.deepEqual(result.result.structuredContent, { answer: 42 })
  assert.deepEqual(JSON.parse(result.result.content[0].text), { answer: 42 })
  assert.deepEqual(calls, [['usage_stats', {}]])
  assert.equal(
    await handle({ jsonrpc: '2.0', method: 'ignored-notification' }),
    undefined,
  )
})

test('MCP discovery and negotiated cache metadata follow the selected protocol version', async () => {
  const handle = handler({ call: () => ({}) })
  const discovery = await handle({
    jsonrpc: '2.0',
    id: 'discover',
    method: 'server/discover',
  })
  assert.ok(discovery.result.supportedVersions.includes('2026-07-28'))
  assert.equal(discovery.result.ttlMs, 300_000)
  assert.equal(discovery.result.cacheScope, 'public')
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: 0, method: 'tools/list' })).error.code,
    -32_000,
  )
  const statelessListing = await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    params: {
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
    },
  })
  assert.equal(statelessListing.result.ttlMs, 300_000)
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).error.code,
    -32_000,
  )

  const modernHandshake = handler({ call: () => ({}) })
  const initialization = await modernHandshake({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2026-07-28',
      clientInfo: {},
      capabilities: {},
    },
  })
  assert.equal(initialization.result.protocolVersion, '2025-11-25')
  await modernHandshake({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  })
  const fallbackListing = await modernHandshake({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  })
  assert.equal(Object.hasOwn(fallbackListing.result, 'ttlMs'), false)

  const legacy = handler({ call: () => ({}) })
  await legacy({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      clientInfo: {},
      capabilities: {},
    },
  })
  await legacy({ jsonrpc: '2.0', method: 'notifications/initialized' })
  const listing = await legacy({ jsonrpc: '2.0', id: 2, method: 'skills/list' })
  assert.equal(Object.hasOwn(listing.result, 'ttlMs'), false)
  assert.equal(Object.hasOwn(listing.result, 'cacheScope'), false)

  const upgraded = await legacy({
    jsonrpc: '2.0',
    id: 3,
    method: 'skills/list',
    params: {
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
    },
  })
  assert.equal(upgraded.result.ttlMs, 300_000)
  assert.equal(upgraded.result.cacheScope, 'public')
  const stillLegacy = await legacy({
    jsonrpc: '2.0',
    id: 4,
    method: 'skills/list',
  })
  assert.equal(Object.hasOwn(stillLegacy.result, 'ttlMs'), false)
})

function fixture(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-wire-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const lines: string[] = []
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString())
      queueMicrotask(callback)
    },
  })
  return { home, output, lines }
}

test('MCP handles split UTF-8, malformed lines, backpressure and unfinished input', async t => {
  const { home, output, lines } = fixture(t)
  const message = Buffer.from(
    JSON.stringify({ jsonrpc: '2.0', id: '😀', method: 'ping' }) + '\n',
  )
  const split = message.indexOf(Buffer.from('😀')) + 1
  await serve({
    home,
    output,
    input: Readable.from([
      Buffer.from('{\n'),
      message.subarray(0, split),
      message.subarray(split),
      Buffer.from('unfinished'),
    ]),
  })
  const responses = lines.map(line => JSON.parse(line))
  assert.equal(responses[0].error.code, -32_700)
  assert.deepEqual(responses[1], { jsonrpc: '2.0', id: '😀', result: {} })
  assert.equal(responses[2].error.code, -32_700)
})

test('MCP serve forwards tool calls through its injected API', async t => {
  const { home, output, lines } = fixture(t)
  const calls: unknown[][] = []
  await serve({
    home,
    output,
    input: Readable.from([
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: {},
          capabilities: {},
        },
      }) + '\n',
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"usage_stats"}}\n',
    ]),
    api: {
      call: (...args: unknown[]) => {
        calls.push(args)
        return { entries: [] }
      },
    },
  })
  assert.deepEqual(calls, [['usage_stats', {}]])
  assert.deepEqual(JSON.parse(lines.at(-1)).result.structuredContent, {
    entries: [],
  })
})

test('MCP serve connects tool calls to the local Vowen daemon by default', async t => {
  const { home, output, lines } = fixture(t)
  t.after(() => stopDaemon(home))
  await serve({
    home,
    output,
    input: Readable.from([
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: {},
          capabilities: {},
        },
      }) + '\n',
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"usage_stats"}}\n',
    ]),
  })
  const response = JSON.parse(lines.at(-1))
  assert.equal(response.result.isError, false)
  assert.deepEqual(response.result.structuredContent.entries, [])
})

test('MCP rejects overlong lines and partial messages and tolerates empty EOF', async t => {
  for (const suffix of ['\n', '']) {
    const { home, output } = fixture(t)
    await assert.rejects(
      serve({
        home,
        output,
        input: Readable.from(['x'.repeat(1_048_577) + suffix]),
      }),
      /exceeds 1 MiB/,
    )
  }
  const { home, output, lines } = fixture(t)
  await serve({ home, output, input: Readable.from(['  ']) })
  assert.deepEqual(lines, [])
})
