import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkAwsCfnText,
  checkAwsSamCfn,
  runCheckAwsSamCfnCli,
} from '../../../../packages/check/code-is-law/check-aws-sam-cfn.mts'

test('checkAwsCfnText catches wildcard IAM, public S3, unencrypted/public RDS, and open 0.0.0.0/0 admin ports', () => {
  const clean = [
    '# SAM template',
    'AWSTemplateFormatVersion: "2010-09-09"',
    'Resources:',
    '  Db:',
    '    Properties:',
    '      PubliclyAccessible: false',
    '      StorageEncrypted: true',
  ].join('\n')
  assert.deepEqual(checkAwsCfnText('template.yaml', clean), [])

  const bad = [
    'AWSTemplateFormatVersion: "2010-09-09"',
    'Resources:',
    '  Bucket:',
    '    Properties:',
    '      AccessControl: PublicRead',
    '  Db:',
    '    Properties:',
    '      PubliclyAccessible: true',
    '  Sg:',
    '    Properties:',
    '      FromPort: 22',
    '      CidrIp: 0.0.0.0/0',
    '  Policy:',
    '    Action: "*"',
    '    Resource: "*"',
  ].join('\n')
  assert.deepEqual(
    checkAwsCfnText('template.yaml', bad).map(v => v.rule),
    [
      'cfn-s3-public-access',
      'cfn-rds-public-or-unencrypted',
      'cfn-sg-open-admin-port',
      'cfn-iam-wildcard-admin',
    ],
  )
})

test('checkAwsSamCfn scans SAM and cloudformation templates and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cfn-'))
  try {
    assert.equal(checkAwsSamCfn(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'template.yml'), 'not-a-cfn-file: true\n')
    assert.equal(checkAwsSamCfn(root).checkedFiles, 0)

    mkdirSync(path.join(root, 'cloudformation'), { recursive: true })
    writeFileSync(
      path.join(root, 'template.yaml'),
      'AWSTemplateFormatVersion: "2010-09-09"\nResources: {}\n',
    )
    writeFileSync(
      path.join(root, 'cloudformation/net.yml'),
      'Resources: {}\n',
    )
    assert.equal(runCheckAwsSamCfnCli([], root), 0)
    assert.equal(runCheckAwsSamCfnCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'cloudformation/bad.yaml'),
      'StorageEncrypted: false\n',
    )
    assert.equal(runCheckAwsSamCfnCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkAwsSamCfn().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-aws-sam-cfn.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
