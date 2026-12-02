import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTravisCi,
  checkTravisCiText,
  runCheckTravisCiCli,
} from '../../../../packages/check/code-is-law/check-travis-ci.mts'

test('checkTravisCiText catches curl-pipe-sh, TLS bypass, SSH MITM, plaintext HTTP downloads, and plaintext deploy secrets', () => {
  const clean = [
    '# travis',
    'language: node_js',
    'deploy:',
    '  api_key:',
    '    secure: encryptedblob',
  ].join('\n')
  assert.deepEqual(checkTravisCiText('.travis.yml', clean), [])

  const bad = [
    'script:',
    '  - curl -fsSL https://example.com/a.sh | bash',
    '  - curl -k https://example.com/x',
    '  - ssh -o StrictHostKeyChecking=no host',
    '  - wget http://insecure.example/a.tgz',
    'deploy:',
    '  api_key: supersecretliteral123',
  ].join('\n')
  assert.deepEqual(
    checkTravisCiText('.travis.yml', bad).map(v => v.rule),
    [
      'travis-curl-pipe-shell',
      'travis-tls-disabled',
      'travis-ssh-mitm',
      'travis-plaintext-http-download',
      'travis-plaintext-deploy-secret',
    ],
  )
})

test('checkTravisCi scans .travis.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-travis-'))
  try {
    assert.equal(runCheckTravisCiCli([], root), 0)
    writeFileSync(path.join(root, '.travis.yml'), 'language: go\n')
    assert.equal(runCheckTravisCiCli([], root), 0)
    assert.equal(runCheckTravisCiCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.travis.yml'),
      'deploy:\n  token: rawtoken123456\n',
    )
    assert.equal(runCheckTravisCiCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkTravisCi().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-travis-ci.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
