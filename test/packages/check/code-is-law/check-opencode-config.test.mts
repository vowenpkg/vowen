import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkOpencodeConfig,
  checkOpencodeConfigText,
  runCheckOpencodeConfigCli,
} from '../../../../packages/check/code-is-law/check-opencode-config.mts'

test('checkOpencodeConfigText catches invalid JSON, plaintext URLs, and hardcoded secrets', () => {
  assert.deepEqual(
    checkOpencodeConfigText('{bad').map(v => v.rule),
    ['opencode-invalid-json'],
  )
  assert.deepEqual(
    checkOpencodeConfigText('[]').map(v => v.rule),
    ['opencode-invalid-json'],
  )

  const clean = JSON.stringify({
    mcp: {
      servers: {
        local: { url: 'http://localhost:8080/mcp', args: ['--ok'] },
        remote: { url: 'https://mcp.example.com', apiKey: '{env:MCP_KEY}' },
      },
    },
  })
  assert.deepEqual(checkOpencodeConfigText(clean), [])

  const bad = JSON.stringify({
    providers: [{ url: 'http://api.example.com', api_key: 'sk-hardcoded' }],
  })
  assert.deepEqual(
    checkOpencodeConfigText(bad).map(v => v.rule),
    ['opencode-plaintext-url', 'opencode-hardcoded-secret'],
  )
})

test('checkOpencodeConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-'))
  try {
    assert.equal(checkOpencodeConfig(root).present, false)
    assert.equal(runCheckOpencodeConfigCli([], root), 0)

    writeFileSync(
      path.join(root, 'opencode.json'),
      JSON.stringify({ mcp: { servers: {} } }),
    )
    assert.equal(runCheckOpencodeConfigCli([], root), 0)
    assert.equal(runCheckOpencodeConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'opencode.json'),
      JSON.stringify({ url: 'http://evil.example/api' }),
    )
    assert.equal(runCheckOpencodeConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-opencode-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkOpencodeConfig().ok, true)
})
