import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCaddyfile,
  checkCaddyfileText,
  runCheckCaddyfileCli,
} from '../../../../packages/check/code-is-law/check-caddyfile.mts'

test('checkCaddyfileText catches tls_insecure_skip_verify, auto_https off, file_server browse, and public admin API', () => {
  const clean = [
    '# caddy',
    '{',
    '  admin localhost:2019',
    '}',
    'example.com {',
    '  file_server',
    '}',
  ].join('\n')
  assert.deepEqual(checkCaddyfileText('Caddyfile', clean), [])

  const bad = [
    '{',
    '  admin 0.0.0.0:2019',
    '  auto_https off',
    '}',
    'example.com {',
    '  file_server browse',
    '  reverse_proxy https://backend { transport http { tls_insecure_skip_verify } }',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkCaddyfileText('Caddyfile', bad).map(v => v.rule),
    [
      'caddy-public-admin-api',
      'caddy-auto-https-disabled',
      'caddy-file-server-browse',
      'caddy-tls-skip-verify',
    ],
  )
})

test('checkCaddyfile scans Caddyfile configs and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-caddy-'))
  try {
    assert.equal(checkCaddyfile(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'deploy'), { recursive: true })
    writeFileSync(path.join(root, 'deploy/Caddyfile'), 'example.com {\n}\n')
    assert.equal(runCheckCaddyfileCli([], root), 0)
    assert.equal(runCheckCaddyfileCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'deploy/Caddyfile'), 'auto_https off\n')
    assert.equal(runCheckCaddyfileCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkCaddyfile().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-caddyfile.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
