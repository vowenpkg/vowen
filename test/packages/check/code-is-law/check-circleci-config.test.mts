import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCircleciConfig,
  checkCircleciConfigText,
  runCheckCircleciConfigCli,
} from '../../../../packages/check/code-is-law/check-circleci-config.mts'

test('checkCircleciConfigText catches unpinned orbs, :latest images, curl-pipe-sh, TLS bypass, and SSH MITM', () => {
  const clean = [
    '# circleci',
    'version: 2.1',
    'orbs:',
    '  node: circleci/node@5.2.0',
    'jobs:',
    '  test:',
    '    docker:',
    '      - image: cimg/node:22.14.0',
  ].join('\n')
  assert.deepEqual(checkCircleciConfigText('.circleci/config.yml', clean), [])

  const bad = [
    'orbs:',
    '  node: circleci/node@volatile',
    'jobs:',
    '  build:',
    '    docker:',
    '      - image: cimg/node:latest',
    '    steps:',
    '      - run: curl -fsSL https://example.com/a.sh | bash',
    '      - run: NODE_TLS_REJECT_UNAUTHORIZED=0 npm test',
    '      - run: ssh -o StrictHostKeyChecking=no host',
  ].join('\n')
  assert.deepEqual(
    checkCircleciConfigText('.circleci/config.yml', bad).map(v => v.rule),
    [
      'circleci-unpinned-orb',
      'circleci-latest-image',
      'circleci-curl-pipe-shell',
      'circleci-tls-disabled',
      'circleci-ssh-mitm',
    ],
  )
})

test('checkCircleciConfig scans .circleci/config.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-circleci-'))
  try {
    assert.equal(checkCircleciConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.circleci'), { recursive: true })
    writeFileSync(
      path.join(root, '.circleci/config.yml'),
      'version: 2.1\njobs:\n  test:\n    docker:\n      - image: cimg/node:22.14.0\n',
    )
    assert.equal(runCheckCircleciConfigCli([], root), 0)
    assert.equal(runCheckCircleciConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.circleci/config.yml'),
      'orbs:\n  bad: acme/orb@dev:alpha\n',
    )
    assert.equal(runCheckCircleciConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkCircleciConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-circleci-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
