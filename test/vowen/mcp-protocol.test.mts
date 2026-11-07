import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { handler, serve } from '../../src/vowen/mcp/server.mjs'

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
