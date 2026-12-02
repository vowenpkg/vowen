import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkEdgeHosting,
  checkEdgeHostingText,
  runCheckEdgeHostingCli,
} from '../../../../packages/check/code-is-law/check-edge-hosting.mts'

test('checkEdgeHostingText catches invalid JSON, plaintext proxies, wildcard CORS+creds, and secrets', () => {
  assert.deepEqual(
    checkEdgeHostingText('vercel.json', '{bad').map(v => v.rule),
    ['edge-invalid-json'],
  )
  assert.deepEqual(
    checkEdgeHostingText('vercel.json', '[]').map(v => v.rule),
    ['edge-invalid-json'],
  )

  assert.deepEqual(
    checkEdgeHostingText(
      'vercel.json',
      JSON.stringify({
        rewrites: [{ source: '/api/:path*', destination: 'https://api.vowen.dev/:path*' }],
        env: { API_TOKEN: '@api_token' },
      }),
    ),
    [],
  )

  const badToml = [
    '[[redirects]]',
    '  from = "/api/*"',
    '  to = "http://backend.internal.example/:splat"',
    '[[headers]]',
    '  [headers.values]',
    '    Access-Control-Allow-Origin = "*"',
    '    Access-Control-Allow-Credentials = "true"',
    '[build.environment]',
    '  API_SECRET = "hardcoded-secret-val"',
  ].join('\n')
  assert.deepEqual(
    checkEdgeHostingText('netlify.toml', badToml).map(v => v.rule),
    [
      'edge-plaintext-proxy-target',
      'edge-wildcard-cors-with-creds',
      'edge-hardcoded-secret',
    ],
  )
})

test('checkEdgeHosting runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-edge-'))
  try {
    assert.equal(runCheckEdgeHostingCli([], root), 0)

    writeFileSync(
      path.join(root, 'vercel.json'),
      JSON.stringify({ cleanUrls: true }),
    )
    assert.equal(checkEdgeHosting(root).checkedFiles, 1)
    assert.equal(runCheckEdgeHostingCli([], root), 0)
    assert.equal(runCheckEdgeHostingCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'vercel.json'),
      JSON.stringify({ rewrites: [{ destination: 'http://evil.example/x' }] }),
    )
    assert.equal(runCheckEdgeHostingCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-edge-hosting.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkEdgeHosting().ok, true)
})
