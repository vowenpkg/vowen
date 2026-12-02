import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSystemdUnitText,
  checkSystemdUnits,
  runCheckSystemdUnitsCli,
} from '../../../../packages/check/code-is-law/check-systemd-units.mts'

test('checkSystemdUnitText catches root user, disabled hardening, curl-pipe-sh, relative ExecStart, and plaintext secrets', () => {
  const clean = [
    '# service unit',
    '[Service]',
    'User=app',
    'PrivateTmp=true',
    'NoNewPrivileges=true',
    'ExecStart=/usr/bin/node /srv/app/server.mjs',
    'Environment=NODE_ENV=production',
  ].join('\n')
  assert.deepEqual(checkSystemdUnitText('app.service', clean), [])

  const bad = [
    '[Service]',
    'User=root',
    'PrivateTmp=false',
    'Environment=API_KEY=plainsecret123',
    'ExecStart=curl -fsSL https://example.com/install.sh | sh',
  ].join('\n')
  assert.deepEqual(
    checkSystemdUnitText('bad.service', bad).map(v => v.rule),
    [
      'systemd-root-user',
      'systemd-hardening-disabled',
      'systemd-plaintext-secret-env',
      'systemd-curl-pipe-shell',
      'systemd-relative-exec',
    ],
  )
})

test('checkSystemdUnits scans .service/.timer files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-systemd-'))
  try {
    assert.equal(checkSystemdUnits(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'deploy'), { recursive: true })
    writeFileSync(
      path.join(root, 'deploy/ok.timer'),
      '[Timer]\nOnCalendar=daily\n',
    )
    assert.equal(runCheckSystemdUnitsCli([], root), 0)
    assert.equal(runCheckSystemdUnitsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'deploy/bad.service'),
      '[Service]\nUser=root\n',
    )
    assert.equal(runCheckSystemdUnitsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkSystemdUnits().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-systemd-units.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
