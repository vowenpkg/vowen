import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPrometheusConfig,
  checkPrometheusText,
  runCheckPrometheusConfigCli,
} from '../../../../packages/check/code-is-law/check-prometheus-config.mts'

test('checkPrometheusText catches insecure_skip_verify, inline credentials, and plaintext http:// remote_write URLs', () => {
  const clean = [
    '# prometheus',
    'remote_write:',
    '  - url: https://prom.example.com/api/v1/write',
    '    bearer_token_file: /etc/prom/token',
  ].join('\n')
  assert.deepEqual(checkPrometheusText('prometheus.yml', clean), [])

  const bad = [
    'remote_write:',
    '  - url: http://prom.example.com/api/v1/write',
    '    tls_config:',
    '      insecure_skip_verify: true',
    '    bearer_token: raw-secret-token',
  ].join('\n')
  assert.deepEqual(
    checkPrometheusText('prometheus.yml', bad).map(v => v.rule),
    [
      'prometheus-plaintext-remote-url',
      'prometheus-tls-skip-verify',
      'prometheus-plaintext-credential',
    ],
  )
})

test('checkPrometheusConfig scans prometheus.yml and prometheus/ and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prom-'))
  try {
    assert.equal(checkPrometheusConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'prometheus'), { recursive: true })
    writeFileSync(
      path.join(root, 'prometheus.yml'),
      'global:\n  scrape_interval: 15s\n',
    )
    writeFileSync(path.join(root, 'prometheus/extra.yaml'), 'groups: []\n')
    assert.equal(runCheckPrometheusConfigCli([], root), 0)
    assert.equal(runCheckPrometheusConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'prometheus.yml'),
      'tls_config:\n  insecure_skip_verify: true\n',
    )
    assert.equal(runCheckPrometheusConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkPrometheusConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-prometheus-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
