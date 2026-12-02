#!/usr/bin/env node
/**
 * @file Enforce AWS CloudFormation / SAM template security hygiene: forbid
 *   wildcard IAM `Action: "*"` + `Resource: "*"`, public S3 buckets
 *   (`PublicRead` / `PublicReadWrite` / `BlockPublicAcls: false`), publicly
 *   accessible or unencrypted RDS (`PubliclyAccessible: true`,
 *   `StorageEncrypted: false`), and open `0.0.0.0/0` ingress on admin/DB ports.
 */

import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, hasRepoFile, readTextCached } from './shared.mts'

export interface AwsCfnViolation {
  file: string
  line: number
  rule:
    | 'cfn-iam-wildcard-admin'
    | 'cfn-s3-public-access'
    | 'cfn-rds-public-or-unencrypted'
    | 'cfn-sg-open-admin-port'
  message: string
}

export interface AwsCfnSummary {
  ok: boolean
  checkedFiles: number
  violations: AwsCfnViolation[]
}

const S3_PUBLIC_RE =
  /(?:AccessControl\s*:\s*['"]?PublicRead(?:Write)?['"]?|BlockPublicAcls\s*:\s*false\b|IgnorePublicAcls\s*:\s*false\b)/u
const RDS_UNSAFE_RE =
  /(?:PubliclyAccessible\s*:\s*true\b|StorageEncrypted\s*:\s*false\b)/u
const ADMIN_PORT_RE = /(?:FromPort|ToPort)\s*:\s*(?:22|3389|3306|5432)\b/u

export function checkAwsCfnText(
  relFile: string,
  text: string,
): AwsCfnViolation[] {
  const violations: AwsCfnViolation[] = []
  const lines = text.split('\n')
  let sawWildcardAction = false
  let wildcardResourceLine = 0
  let recentAdminPortLine = -10

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (S3_PUBLIC_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'cfn-s3-public-access',
        message:
          'Forbid public S3 ACLs or disabling BlockPublicAcls in CloudFormation/SAM.',
      })
    }
    if (RDS_UNSAFE_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'cfn-rds-public-or-unencrypted',
        message:
          'Keep RDS instances private (PubliclyAccessible: false) and encrypted (StorageEncrypted: true).',
      })
    }
    if (/^(?:-\s*)?Action\s*:\s*['"]\*['"]$/u.test(trimmed)) {
      sawWildcardAction = true
    }
    if (/^(?:-\s*)?Resource\s*:\s*['"]\*['"]$/u.test(trimmed)) {
      wildcardResourceLine = lineNo
    }
    if (ADMIN_PORT_RE.test(trimmed)) {
      recentAdminPortLine = lineNo
    }
    if (
      /CidrIp\s*:\s*['"]?0\.0\.0\.0\/0['"]?/u.test(trimmed) &&
      lineNo - recentAdminPortLine <= 5
    ) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'cfn-sg-open-admin-port',
        message:
          'Do not expose SSH/RDP/DB ports to 0.0.0.0/0 in SecurityGroup ingress.',
      })
    }
  }
  if (sawWildcardAction && wildcardResourceLine > 0) {
    violations.push({
      file: relFile,
      line: wildcardResourceLine,
      rule: 'cfn-iam-wildcard-admin',
      message:
        'Scope IAM policies instead of combining Action: "*" with Resource: "*".',
    })
  }
  return violations
}

function findCfnFiles(rootDir: string): string[] {
  const found: string[] = []
  for (const name of ['template.yaml', 'template.yml']) {
    if (
      hasRepoFile(rootDir, name) &&
      /AWSTemplateFormatVersion|AWS::Serverless/u.test(
        readTextCached(rootDir, name),
      )
    ) {
      found.push(name)
    }
  }
  collectFiles(
    rootDir,
    path.resolve(rootDir, 'cloudformation'),
    name => name.endsWith('.yml') || name.endsWith('.yaml'),
    found,
  )
  return found.toSorted()
}

export function checkAwsSamCfn(rootDir = REPO_ROOT): AwsCfnSummary {
  const files = findCfnFiles(rootDir)
  const violations: AwsCfnViolation[] = []
  for (const rel of files) {
    violations.push(...checkAwsCfnText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckAwsSamCfnCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkAwsSamCfn(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `AWS CloudFormation/SAM check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce AWS CloudFormation/SAM security (scoped IAM, private S3/RDS, no 0.0.0.0/0 admin ports)',
  help: 'Usage: node check-aws-sam-cfn.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckAwsSamCfnCli, meta)
}
