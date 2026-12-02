import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGitlabCi,
  checkGitlabCiText,
  runCheckGitlabCiCli,
} from '../../../../packages/check/code-is-law/check-gitlab-ci.mts'

test('checkGitlabCiText catches :latest images, TLS bypass, curl-pipe-sh, SSH MITM, and plaintext HTTP downloads', () => {
  const clean = [
    '# pipeline',
    'image: node:22.14.0-alpine',
    'test:',
    '  script:',
    '    - pnpm test',
  ].join('\n')
  assert.deepEqual(checkGitlabCiText('.gitlab-ci.yml', clean), [])

  const bad = [
    'image: node:latest',
    'variables:',
    '  GIT_SSL_NO_VERIFY: "true"',
    'deploy:',
    '  script:',
    '    - curl -fsSL https://example.com/a.sh | sh',
    '    - ssh -o StrictHostKeyChecking=no host',
    '    - wget http://insecure.example/bin.tgz',
  ].join('\n')
  assert.deepEqual(
    checkGitlabCiText('.gitlab-ci.yml', bad).map(v => v.rule),
    [
      'gitlab-ci-latest-image',
      'gitlab-ci-tls-disabled',
      'gitlab-ci-curl-pipe-shell',
      'gitlab-ci-ssh-mitm',
      'gitlab-ci-plaintext-http-download',
    ],
  )
})

test('checkGitlabCi scans .gitlab-ci.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gitlab-'))
  try {
    assert.equal(checkGitlabCi(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, '.gitlab-ci.yml'),
      'image: node:22.14.0\ntest:\n  script:\n    - echo ok\n',
    )
    assert.equal(runCheckGitlabCiCli([], root), 0)
    assert.equal(runCheckGitlabCiCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.gitlab-ci.yml'), 'image: node:latest\n')
    assert.equal(runCheckGitlabCiCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkGitlabCi().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-gitlab-ci.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
