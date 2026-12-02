import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkNginxConfig,
  checkNginxConfigText,
  runCheckNginxConfigCli,
} from '../../../../packages/check/code-is-law/check-nginx-config.mts'

test('checkNginxConfigText catches server_tokens, weak TLS, autoindex, proxy_ssl_verify off, and wildcard CORS+credentials', () => {
  const clean = [
    '# server_tokens on;',
    'server_tokens off;',
    'ssl_protocols TLSv1.2 TLSv1.3;',
    'autoindex off;',
    'proxy_ssl_verify on;',
  ].join('\n')
  assert.deepEqual(checkNginxConfigText('nginx.conf', clean), [])

  const bad = [
    'server_tokens on;',
    'ssl_protocols TLSv1 TLSv1.1 TLSv1.2;',
    'autoindex on;',
    'proxy_ssl_verify off;',
    "add_header Access-Control-Allow-Origin '*';",
    "add_header Access-Control-Allow-Credentials 'true';",
  ].join('\n')
  assert.deepEqual(
    checkNginxConfigText('nginx.conf', bad).map(v => v.rule),
    [
      'nginx-server-tokens-enabled',
      'nginx-weak-tls-protocol',
      'nginx-autoindex-enabled',
      'nginx-proxy-ssl-verify-off',
      'nginx-wildcard-cors-credentials',
    ],
  )
})

test('checkNginxConfig scans nginx configs and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-nginx-'))
  try {
    assert.equal(checkNginxConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'deploy'), { recursive: true })
    writeFileSync(
      path.join(root, 'deploy/site.nginx.conf'),
      'server_tokens off;\n',
    )
    assert.equal(runCheckNginxConfigCli([], root), 0)
    assert.equal(runCheckNginxConfigCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'nginx.conf'), 'autoindex on;\n')
    assert.equal(runCheckNginxConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkNginxConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-nginx-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
