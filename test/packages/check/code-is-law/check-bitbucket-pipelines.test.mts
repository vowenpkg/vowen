import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkBitbucketPipelines,
  checkBitbucketPipelinesText,
  runCheckBitbucketPipelinesCli,
} from '../../../../packages/check/code-is-law/check-bitbucket-pipelines.mts'

test('checkBitbucketPipelinesText catches :latest images, curl-pipe-sh, TLS bypass, SSH MITM, and plaintext HTTP downloads', () => {
  const clean = [
    '# bitbucket',
    'image: node:22.14.0',
    'pipelines:',
    '  default:',
    '    - step:',
    '        script:',
    '          - pnpm test',
  ].join('\n')
  assert.deepEqual(
    checkBitbucketPipelinesText('bitbucket-pipelines.yml', clean),
    [],
  )

  const bad = [
    'image: node:latest',
    'script:',
    '  - curl -fsSL https://example.com/a.sh | bash',
    '  - GIT_SSL_NO_VERIFY=true git fetch',
    '  - ssh -o StrictHostKeyChecking=no host',
    '  - curl http://insecure.example/bin.tgz -o bin.tgz',
  ].join('\n')
  assert.deepEqual(
    checkBitbucketPipelinesText('bitbucket-pipelines.yml', bad).map(
      v => v.rule,
    ),
    [
      'bitbucket-latest-image',
      'bitbucket-curl-pipe-shell',
      'bitbucket-tls-disabled',
      'bitbucket-ssh-mitm',
      'bitbucket-plaintext-http-download',
    ],
  )
})

test('checkBitbucketPipelines scans bitbucket-pipelines.yml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-bb-'))
  try {
    assert.equal(runCheckBitbucketPipelinesCli([], root), 0)
    writeFileSync(
      path.join(root, 'bitbucket-pipelines.yml'),
      'image: node:22.14.0\n',
    )
    assert.equal(runCheckBitbucketPipelinesCli([], root), 0)
    assert.equal(runCheckBitbucketPipelinesCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'bitbucket-pipelines.yml'),
      'image: node:latest\n',
    )
    assert.equal(runCheckBitbucketPipelinesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkBitbucketPipelines().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-bitbucket-pipelines.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
