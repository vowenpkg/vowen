import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  createPackageMetadataToolHandler,
  PACKAGE_METADATA_TOOL,
} from '../../../packages/mcp/index.mts'
import { connect } from '../../../src/vowen/daemon.mts'
import { handler } from '../../../src/vowen/mcp/server.mts'
import { stateStore } from '../../../src/vowen/mcp/state.mts'
import { service, tools } from '../../../src/vowen/mcp/tools.mts'

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('vowen-mcp registers lookup_package_metadata with openWorldHint and serves JSON-RPC calls', async t => {
  const toolDef = tools.find(entry => entry.name === PACKAGE_METADATA_TOOL.name)
  assert.ok(toolDef)
  assert.equal(toolDef.annotations.readOnlyHint, true)
  assert.equal(toolDef.annotations.destructiveHint, false)
  assert.equal(toolDef.annotations.idempotentHint, true)
  assert.equal(toolDef.annotations.openWorldHint, true)

  const home = makeTempDir(t, 'vowen-mcp-srv-')
  const store = stateStore(home)
  const toolHandler = createPackageMetadataToolHandler({
    cacheDir: false,
    maxRequestsPerMinute: 0,
    fetchImpl: async input => {
      const url = String(input)
      if (url.endsWith('/versions/1.0.0')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            publishedAt: '2025-05-01T00:00:00Z',
            licenses: ['MIT'],
            advisoryKeys: [{ id: 'OSV-2025-1' }],
            isDeprecated: false,
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  })
  const api = service(store, undefined, undefined, undefined, toolHandler)
  const handle = handler(api)

  await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', clientInfo: {}, capabilities: {} },
  })
  await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })

  const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.ok(
    list.result.tools.some(
      (entry: { name: string }) => entry.name === 'lookup_package_metadata',
    ),
  )

  const reply = await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'lookup_package_metadata',
      arguments: {
        purl: 'pkg:cargo/serde@1.0.0',
        includeVersions: false,
        includeDependencies: false,
        includeScorecard: false,
      },
    },
  })
  assert.equal(reply.result.isError, false)
  assert.equal(reply.result.structuredContent.found, true)
  assert.equal(reply.result.structuredContent.system, 'cargo')
  assert.deepEqual(reply.result.structuredContent.advisories, ['OSV-2025-1'])

  const invalid = await handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'lookup_package_metadata',
      arguments: { unknownField: true },
    },
  })
  assert.equal(invalid.result.isError, true)
})

test('daemon client extends socket timeout for lookup_package_metadata while keeping 5s for local requests', async () => {
  const seenTimeouts: number[] = []
  const runWithRequest = async (request: Record<string, unknown>) => {
    const socket = new EventEmitter() as EventEmitter & {
      setTimeout: (ms: number, cb: () => void) => void
      destroy: () => void
      end: () => void
    }
    socket.setTimeout = ms => {
      seenTimeouts.push(ms)
    }
    socket.destroy = () => {}
    socket.end = () => {}
    const promise = connect('pipe', request, {
      platform: 'win32',
      createConnection: () => socket as never,
    })
    socket.emit('connect')
    socket.emit('data', Buffer.from('{"ok":true,"result":{"ok":true}}\n'))
    await promise
  }

  await runWithRequest({ operation: 'status' })
  await runWithRequest({
    operation: 'call',
    name: 'lookup_package_metadata',
    args: { purl: 'pkg:npm/lodash' },
  })
  assert.deepEqual(seenTimeouts, [5000, 30_000])
})

test('built dist/bin/vowen-mcp.cjs exposes lookup_package_metadata over stdio', () => {
  const input =
    [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'test', version: '0.1.0' },
          capabilities: {},
        },
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    ].join('\n') + '\n'

  const proc = spawnSync(
    process.execPath,
    [path.resolve('dist/bin/vowen-mcp.cjs')],
    { input, encoding: 'utf8', timeout: 10_000 },
  )
  assert.equal(proc.status, 0, proc.stderr)
  const responses = proc.stdout
    .trim()
    .split('\n')
    .map(
      line =>
        JSON.parse(line) as {
          id?: number
          result?: {
            tools?: Array<{
              name: string
              annotations?: { openWorldHint?: boolean }
            }>
          }
        },
    )
  const listResp = responses.find(r => r.id === 2)
  const tool = listResp?.result?.tools?.find(
    entry => entry.name === 'lookup_package_metadata',
  )
  assert.ok(tool, 'expected lookup_package_metadata in built tools/list')
  assert.equal(tool.annotations?.openWorldHint, true)
})
