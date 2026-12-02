import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMcpConfig,
  checkMcpConfigText,
  runCheckMcpConfigCli,
} from '../../../../packages/check/code-is-law/check-mcp-config.mts'

test('checkMcpConfigText validates JSON shape, remote URLs, and env secrets', () => {
  assert.deepEqual(
    checkMcpConfigText('.mcp.json', '{not valid json').map(v => v.rule),
    ['mcp-invalid-json'],
  )
  assert.deepEqual(
    checkMcpConfigText('.mcp.json', '[]').map(v => v.rule),
    ['mcp-invalid-json'],
  )

  const clean = JSON.stringify({
    mcpServers: {
      local: {
        url: 'http://localhost:3333/mcp',
        env: { API_TOKEN: '${API_TOKEN}', MODE: 'dev', EMPTY_TOKEN: '' },
      },
      remote: {
        url: 'https://mcp.example.com/sse',
        env: { AUTH_KEY: '$AUTH_KEY' },
      },
      ignored: 'not-an-object',
    },
  })
  assert.deepEqual(checkMcpConfigText('.mcp.json', clean), [])
  assert.deepEqual(
    checkMcpConfigText(
      '.mcp.json',
      JSON.stringify({ mcpServers: { s: { env: { API_TOKEN: 123 } } } }),
    ),
    [],
  )
  assert.deepEqual(checkMcpConfigText('.mcp.json', '{}'), [])

  const bad = JSON.stringify({
    mcpServers: {
      insecure: {
        url: 'http://mcp.example.com/sse',
        env: { GITHUB_TOKEN: 'ghp_hardcoded12345' },
      },
    },
  })
  assert.deepEqual(
    checkMcpConfigText('.mcp.json', bad).map(v => v.rule),
    ['mcp-plaintext-remote-url', 'mcp-hardcoded-env-secret'],
  )
})

test('checkMcpConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-'))
  try {
    assert.equal(runCheckMcpConfigCli([], root), 0)

    mkdirSync(path.join(root, '.cursor'), { recursive: true })
    writeFileSync(
      path.join(root, '.mcp.json'),
      JSON.stringify({ mcpServers: {} }),
    )
    writeFileSync(
      path.join(root, '.cursor/mcp.json'),
      JSON.stringify({ mcpServers: { s: { url: 'https://mcp.example.com' } } }),
    )
    assert.equal(checkMcpConfig(root).checkedFiles, 2)
    assert.equal(runCheckMcpConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.mcp.json'),
      JSON.stringify({
        mcpServers: { bad: { env: { SECRET_KEY: 'literal-secret' } } },
      }),
    )
    assert.equal(runCheckMcpConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-mcp-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkMcpConfig().ok, true)
})
