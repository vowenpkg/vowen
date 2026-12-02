import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkHaproxyConfig,
  checkHaproxyText,
  runCheckHaproxyConfigCli,
} from '../../../../packages/check/code-is-law/check-haproxy-config.mts'

test('checkHaproxyText catches verify none, weak TLS, plaintext stats auth, and root user', () => {
  const clean = [
    '# haproxy',
    'global',
    '  user haproxy',
    '  ssl-default-bind-options ssl-min-ver TLSv1.2',
    'backend app',
    '  server s1 10.0.0.1:443 ssl verify required',
  ].join('\n')
  assert.deepEqual(checkHaproxyText('haproxy.cfg', clean), [])

  const bad = [
    'global',
    '  user root',
    '  ssl-default-bind-options ssl-min-ver TLSv1.1',
    'listen stats',
    '  stats auth admin:secret123',
    'backend app',
    '  server s1 10.0.0.1:443 ssl verify none',
  ].join('\n')
  assert.deepEqual(
    checkHaproxyText('haproxy.cfg', bad).map(v => v.rule),
    [
      'haproxy-root-user',
      'haproxy-weak-tls-version',
      'haproxy-plaintext-stats-auth',
      'haproxy-tls-verify-none',
    ],
  )
})

test('checkHaproxyConfig scans haproxy.cfg files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-haproxy-'))
  try {
    assert.equal(checkHaproxyConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'infra'), { recursive: true })
    writeFileSync(
      path.join(root, 'infra/haproxy.cfg'),
      'global\n  user haproxy\n',
    )
    assert.equal(runCheckHaproxyConfigCli([], root), 0)
    assert.equal(runCheckHaproxyConfigCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'infra/haproxy.cfg'), 'user root\n')
    assert.equal(runCheckHaproxyConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkHaproxyConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-haproxy-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
