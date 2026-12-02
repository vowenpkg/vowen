import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkAzurePipelines,
  checkAzurePipelinesText,
  runCheckAzurePipelinesCli,
} from '../../../../packages/check/code-is-law/check-azure-pipelines.mts'

test('checkAzurePipelinesText catches :latest images, curl-pipe-sh, TLS bypass, SSH MITM, and plaintext HTTP downloads', () => {
  const clean = [
    '# azure',
    'container: node:22.14.0-alpine',
    'steps:',
    '  - script: pnpm test',
  ].join('\n')
  assert.deepEqual(checkAzurePipelinesText('azure-pipelines.yml', clean), [])

  const bad = [
    'container: node:latest',
    'steps:',
    '  - script: curl -fsSL https://example.com/a.sh | sh',
    '  - script: NODE_TLS_REJECT_UNAUTHORIZED=0 npm test',
    '  - script: ssh -o StrictHostKeyChecking=no host',
    '  - script: wget http://insecure.example/bin.tgz',
  ].join('\n')
  assert.deepEqual(
    checkAzurePipelinesText('azure-pipelines.yml', bad).map(v => v.rule),
    [
      'azure-pipelines-latest-image',
      'azure-pipelines-curl-pipe-shell',
      'azure-pipelines-tls-disabled',
      'azure-pipelines-ssh-mitm',
      'azure-pipelines-plaintext-http-download',
    ],
  )
})

test('checkAzurePipelines scans azure-pipelines.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-azp-'))
  try {
    assert.equal(checkAzurePipelines(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'azure-pipelines.yml'),
      'steps:\n  - script: echo ok\n',
    )
    assert.equal(runCheckAzurePipelinesCli([], root), 0)
    assert.equal(runCheckAzurePipelinesCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'azure-pipelines.yml'),
      'image: node:latest\n',
    )
    assert.equal(runCheckAzurePipelinesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkAzurePipelines().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-azure-pipelines.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
