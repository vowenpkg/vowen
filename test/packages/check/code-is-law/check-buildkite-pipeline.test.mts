import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBuildkitePipeline,
  checkBuildkiteText,
  runCheckBuildkitePipelineCli,
} from '../../../../packages/check/code-is-law/check-buildkite-pipeline.mts'

test('checkBuildkiteText catches mutable plugin refs, :latest images, curl-pipe-sh, TLS bypass, and SSH MITM', () => {
  const clean = [
    '# buildkite',
    'steps:',
    '  - plugins:',
    '      - docker#v5.11.0:',
    '          image: node:22.14.0',
  ].join('\n')
  assert.deepEqual(checkBuildkiteText('.buildkite/pipeline.yml', clean), [])

  const bad = [
    'steps:',
    '  - plugins:',
    '      - docker#main:',
    '          image: node:latest',
    '    command: curl -fsSL https://example.com/a.sh | sh',
    '  - command: NODE_TLS_REJECT_UNAUTHORIZED=0 pnpm test',
    '  - command: ssh -o StrictHostKeyChecking=no host',
  ].join('\n')
  assert.deepEqual(
    checkBuildkiteText('.buildkite/pipeline.yml', bad).map(v => v.rule),
    [
      'buildkite-mutable-plugin-ref',
      'buildkite-latest-image',
      'buildkite-curl-pipe-shell',
      'buildkite-tls-disabled',
      'buildkite-ssh-mitm',
    ],
  )
})

test('checkBuildkitePipeline scans .buildkite/pipeline.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-bk-'))
  try {
    assert.equal(checkBuildkitePipeline(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.buildkite'), { recursive: true })
    writeFileSync(
      path.join(root, '.buildkite/pipeline.yml'),
      'steps:\n  - command: echo ok\n',
    )
    assert.equal(runCheckBuildkitePipelineCli([], root), 0)
    assert.equal(runCheckBuildkitePipelineCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.buildkite/pipeline.yml'),
      'steps:\n  - plugins:\n      - docker#master: {}\n',
    )
    assert.equal(runCheckBuildkitePipelineCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkBuildkitePipeline().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-buildkite-pipeline.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
