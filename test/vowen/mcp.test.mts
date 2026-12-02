import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  statSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { stateStore } from '../../src/vowen/mcp/state.mts'
import { service } from '../../src/vowen/mcp/tools.mts'
import { handler } from '../../src/vowen/mcp/server.mts'
import { SOURCE } from '../../src/vowen/catalog.mts'
import { stopDaemon } from '../../src/vowen/daemon.mts'
function dir(t) {
  const d = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-'))
  t.after(async () => {
    await stopDaemon(d)
    rmSync(d, { recursive: true, force: true })
  })
  return d
}
test('MCP discovers archives, counts impressions separately, deduplicates uses and recommends restoration', t => {
  const home = dir(t)
  let now = 1000
  const store = stateStore(home, () => now),
    api = service(store, () => now)
  const result = api.call('suggest_snippets', { query: 'debounce' })
  assert.ok(
    result.snippets.some(
      e => e.id === 'utility/promises/debounce' && e.status === 'archived',
    ),
  )
  assert.equal(store.stats().get('utility/promises/debounce').copied, 0)
  assert.equal(
    api.call('record_use', { id: 'utility/promises/debounce', eventId: 'one' })
      .recorded,
    true,
  )
  assert.equal(
    api.call('record_use', { id: 'utility/promises/debounce', eventId: 'one' })
      .recorded,
    false,
  )
  api.call('record_use', { id: 'utility/promises/debounce', eventId: 'two' })
  assert.ok(
    api
      .call('review_lifecycle')
      .recommendations.some(
        e => e.id === 'utility/promises/debounce' && e.to === 'active',
      ),
  )
  assert.equal(
    api.call('review_lifecycle').recommendations.some(e => e.to === 'archived'),
    false,
  )
  now += 181 * 86_400_000
  const review = api.call('review_lifecycle', { pinned: ['utility/sha256'] })
  assert.ok(review.recommendations.some(e => e.to === 'archived'))
  assert.ok(!review.recommendations.some(e => e.id === 'utility/sha256'))
  assert.ok(!review.recommendations.some(e => e.id === 'utility/run-check'))
  if (process.platform !== 'win32') {
    assert.equal(statSync(store.directory).mode & 0o777, 0o700)
    assert.equal(
      statSync(path.join(store.directory, 'started.json')).mode & 0o777,
      0o600,
    )
  }
  const saved = readdirSync(store.directory)
    .map(f => readFileSync(path.join(store.directory, f), 'utf8'))
    .join('')
  assert.ok(!saved.includes('one')) // event deduplication token is hashed, not stored.
})
test('local statuses are recoverable; safe-delete is discoverable; invalid calls do not count', t => {
  const store = stateStore(dir(t)),
    api = service(store)
  assert.ok(
    api
      .call('suggest_snippets', { query: 'safe delete hook cleanup' })
      .snippets.some(e => e.id === 'utility/safe-delete'),
  )
  api.call('set_status', { id: 'utility/safe-delete', status: 'removed' })
  assert.ok(
    !api
      .call('suggest_snippets', { query: 'safe delete' })
      .snippets.some(e => e.id === 'utility/safe-delete'),
  )
  api.call('set_status', { id: 'utility/safe-delete', status: 'active' })
  assert.equal(
    api.call('get_snippet', { id: 'utility/safe-delete' }).status,
    'active',
  )
  assert.throws(() => api.call('record_use', { id: 'made-up', eventId: 'x' }))
  assert.throws(() => api.call('suggest_snippets', { query: 'x', limit: -1 }))
  assert.throws(() =>
    api.call('suggest_snippets', { query: 'x', unexpected: true }),
  )
})
test('MCP preview has no repository writes and does not count use', t => {
  const store = stateStore(dir(t)),
    api = service(store),
    repo = dir(t)
  const preview = api.call('preview_inline', {
    ids: ['utility/sha256'],
    root: repo,
  })
  assert.ok(preview.changes.some(c => c.file.includes('.test.mts')))
  assert.deepEqual(readdirSync(repo), [])
  assert.equal(store.stats().get('utility/sha256').copied, 0)
})
test('MCP context discovery is read-only and reports mixed roots', t => {
  const api = service(stateStore(dir(t))),
    repo = dir(t)
  writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ packageManager: 'npm@11.0.0' }),
  )
  writeFileSync(path.join(repo, 'Cargo.toml'), '[package]\nname = "sample"\n')

  const result = api.call('discover_contexts', { root: repo })
  assert.deepEqual(result.contexts, [
    { path: '.', profile: 'javascript', conditions: ['npm'] },
    { path: '.', profile: 'rust', conditions: [] },
  ])
  assert.equal(result.topology.shape, 'solo')
  assert.deepEqual(readdirSync(repo).toSorted(), ['Cargo.toml', 'package.json'])
  assert.throws(() => api.call('discover_contexts', { root: 'missing' }))
  assert.throws(
    () =>
      api.call('discover_contexts', { root: path.join(repo, 'Cargo.toml') }),
    /must be a directory/,
  )
})
test('state rejects symlinked private directories', t => {
  const home = dir(t),
    outside = dir(t)
  symlinkSync(outside, path.join(home, 'state'))
  assert.throws(() => stateStore(home), /real directory/)
  assert.deepEqual(readdirSync(outside), [])
})
test('MCP enforces handshake and returns structured tool errors', async () => {
  const handle = handler({
    call() {
      throw new Error('Invalid contract')
    },
  })
  assert.equal(
    (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).error.code,
    -32_000,
  )
  const result = await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: 'future', clientInfo: {}, capabilities: {} },
  })
  assert.equal(result.result.protocolVersion, '2025-11-25')
  assert.equal(
    await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    undefined,
  )
  assert.ok(
    (await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).result.tools
      .length,
  )
  assert.equal(
    (
      await handle({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_snippet', arguments: {} },
      })
    ).result.isError,
    true,
  )
})
test('real stdio MCP process emits only protocol responses and exits on EOF', t => {
  const input =
    [
      '{invalid}',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'test', version: '1' },
          capabilities: {},
        },
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'suggest_snippets',
          arguments: { query: 'safe delete' },
        },
      }),
    ].join('\n') + '\n'
  const result = spawnSync(
    process.execPath,
    [path.join(SOURCE, 'dist/bin/vowen-mcp.mts'), '--home', dir(t)],
    { input, encoding: 'utf8', timeout: 10_000 },
  )
  assert.equal(result.status, 0, result.stderr)
  const replies = result.stdout
    .trim()
    .split('\n')
    .map(s => JSON.parse(s))
  assert.equal(replies.length, 4)
  assert.equal(replies[0].error.code, -32_700)
  assert.equal(replies[3].result.isError, false)
})

test('re-archiving resets restoration demand without erasing lifetime usage', t => {
  const store = stateStore(dir(t)),
    api = service(store)
  const id = 'utility/promises/debounce'
  api.call('record_use', { id, eventId: 'first' })
  api.call('record_use', { id, eventId: 'second' })
  api.call('set_status', { id, status: 'active' })
  api.call('set_status', { id, status: 'archived' })
  assert.ok(
    !api.call('review_lifecycle').recommendations.some(e => e.id === id),
  )
  assert.equal(store.stats().get(id).copied, 2)
})
