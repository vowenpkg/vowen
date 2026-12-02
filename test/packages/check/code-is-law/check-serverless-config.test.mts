import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkServerlessConfig,
  checkServerlessText,
  runCheckServerlessConfigCli,
} from '../../../../packages/check/code-is-law/check-serverless-config.mts'

test('checkServerlessText catches wildcard IAM, public bucket, TLS bypass, hardcoded AWS key, and plaintext http://', () => {
  const clean = [
    '# serverless',
    'service: demo',
    'provider:',
    '  name: aws',
    '  deploymentBucket:',
    '    blockPublicAccess: true',
    '  environment:',
    '    API_URL: https://api.example.com',
  ].join('\n')
  assert.deepEqual(checkServerlessText('serverless.yml', clean), [])

  const bad = [
    'provider:',
    '  deploymentBucket:',
    '    blockPublicAccess: false',
    '  environment:',
    '    NODE_TLS_REJECT_UNAUTHORIZED: "0"',
    '    KEY: AKIA1234567890ABCDEF',
    '    API: http://api.example.com',
    '  iamRoleStatements:',
    '    - Action: "*"',
    '      Resource: "*"',
  ].join('\n')
  assert.deepEqual(
    checkServerlessText('serverless.yml', bad).map(v => v.rule),
    [
      'serverless-public-deployment-bucket',
      'serverless-tls-disabled',
      'serverless-hardcoded-aws-key',
      'serverless-plaintext-http',
      'serverless-iam-wildcard',
    ],
  )
})

test('checkServerlessConfig scans serverless.yml/yaml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-sls-'))
  try {
    assert.equal(checkServerlessConfig(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'serverless.yml'), 'service: demo\n')
    assert.equal(runCheckServerlessConfigCli([], root), 0)
    assert.equal(runCheckServerlessConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'serverless.yml'),
      'blockPublicAccess: false\n',
    )
    assert.equal(runCheckServerlessConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkServerlessConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-serverless-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
