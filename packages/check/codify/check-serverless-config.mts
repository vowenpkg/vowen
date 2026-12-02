#!/usr/bin/env node
/**
 * @file Enforce Serverless Framework (`serverless.yml` / `serverless.yaml`)
 *   security hygiene: forbid wildcard IAM `Action: "*"` + `Resource: "*"`,
 *   `blockPublicAccess: false`, `NODE_TLS_REJECT_UNAUTHORIZED: "0"`, hardcoded
 *   AWS access keys, and plaintext `http://` external endpoints.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ServerlessViolation {
  file: string
  line: number
  rule:
    | 'serverless-iam-wildcard'
    | 'serverless-public-deployment-bucket'
    | 'serverless-tls-disabled'
    | 'serverless-hardcoded-aws-key'
    | 'serverless-plaintext-http'
  message: string
}

export interface ServerlessConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: ServerlessViolation[]
}

const CANDIDATES = ['serverless.yml', 'serverless.yaml']

export function checkServerlessText(
  relFile: string,
  text: string,
): ServerlessViolation[] {
  const violations: ServerlessViolation[] = []
  const lines = text.split('\n')
  let sawWildcardAction = false
  let wildcardResourceLine = 0

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (
      /^(?:-\s*)?['"]\*['"]$/u.test(trimmed) ||
      /Action\s*:\s*['"]\*['"]/u.test(trimmed)
    ) {
      sawWildcardAction = true
    }
    if (/Resource\s*:\s*['"]\*['"]/u.test(trimmed)) {
      wildcardResourceLine = lineNo
    }
    if (/\bblockPublicAccess\s*:\s*false\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'serverless-public-deployment-bucket',
        message:
          'Keep deploymentBucket.blockPublicAccess enabled in Serverless config.',
      })
    }
    if (/\bNODE_TLS_REJECT_UNAUTHORIZED\s*:\s*['"]?0['"]?\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'serverless-tls-disabled',
        message:
          'Never set NODE_TLS_REJECT_UNAUTHORIZED: 0 in Serverless environment.',
      })
    }
    if (/\bAKIA[0-9A-Z]{16}\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'serverless-hardcoded-aws-key',
        message: 'Never commit AWS access keys in serverless.yml.',
      })
    }
    if (
      /https?:\/\//iu.test(trimmed) &&
      /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu.test(trimmed)
    ) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'serverless-plaintext-http',
        message: 'Use https:// for external endpoints in serverless.yml.',
      })
    }
  }
  if (sawWildcardAction && wildcardResourceLine > 0) {
    violations.push({
      file: relFile,
      line: wildcardResourceLine,
      rule: 'serverless-iam-wildcard',
      message:
        'Scope IAM statements instead of combining wildcard Action and Resource: "*".',
    })
  }
  return violations
}

export function checkServerlessConfig(
  rootDir = REPO_ROOT,
): ServerlessConfigSummary {
  const violations: ServerlessViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkServerlessText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckServerlessConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkServerlessConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Serverless config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Serverless Framework security hygiene (scoped IAM, private bucket, TLS, no hardcoded keys)',
  help: 'Usage: node check-serverless-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckServerlessConfigCli, meta)
}
