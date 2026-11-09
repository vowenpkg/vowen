import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DISTRIBUTION } from '../../src/vowen/catalog.mjs'
import { daemonStatus, stopDaemon } from '../../src/vowen/daemon.mjs'

test('MCP lazily starts a daemon shared by the CLI until explicitly stopped', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-'))
  t.after(async () => {
    await stopDaemon(home)
    rmSync(home, { recursive: true, force: true })
  })

  assert.deepEqual(await daemonStatus(home), { running: false })
  const mcpInput =
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'daemon-test', version: '1' },
          capabilities: {},
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'suggest_snippets',
          arguments: { query: 'array unique' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'usage_stats', arguments: {} },
      },
    ]
      .map(message => JSON.stringify(message))
      .join('\n') + '\n'
  const mcp = spawnSync(
    process.execPath,
    [path.join(DISTRIBUTION, 'bin/vowen-mcp.mjs'), '--home', home],
    {
      input: mcpInput,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    },
  )
  assert.equal(mcp.status, 0, mcp.stderr)
  const replies = mcp.stdout
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  assert.equal(replies.length, 3)
  assert.ok(replies[1].result.structuredContent.snippets.length)
  assert.ok(
    replies[2].result.structuredContent.entries.some(
      entry => entry.suggested > 0,
    ),
  )
  const started = await daemonStatus(home)
  assert.equal(started.running, true)
  assert.ok(Number.isInteger(started.pid))

  const cli = spawnSync(
    process.execPath,
    [path.join(DISTRIBUTION, 'bin/vowen.mjs'), 'catalog', '--json'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        VOWEN_HOME: home,
      },
    },
  )
  assert.equal(cli.status, 0, cli.stderr)
  assert.ok(JSON.parse(cli.stdout).length)
  assert.equal((await daemonStatus(home)).pid, started.pid)

  const stopped = spawnSync(
    process.execPath,
    [
      path.join(DISTRIBUTION, 'bin/vowen.mjs'),
      'daemon',
      'stop',
      '--home',
      home,
      '--json',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, VOWEN_HOME: home },
    },
  )
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.equal(JSON.parse(stopped.stdout).running, false)
  for (let attempt = 0; attempt < 30; attempt++) {
    if (!(await daemonStatus(home)).running) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.fail('Vowen daemon did not stop')
})
