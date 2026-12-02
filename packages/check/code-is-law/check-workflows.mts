#!/usr/bin/env node
/**
 * @file Enforce GitHub Actions workflow security hygiene: every third-party
 *   `uses:` must be pinned to a 40-char commit SHA, every workflow must declare
 *   top-level `permissions:`, and `pull_request_target` must not check out
 *   untrusted PR head refs.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface WorkflowViolation {
  file: string
  line: number
  rule:
    | 'unpinned-action-ref'
    | 'unlabelled-action-sha'
    | 'unpinned-docker-image'
    | 'missing-permissions-block'
    | 'broad-write-permissions'
    | 'unsafe-pull-request-target-checkout'
    | 'workflow-template-injection'
    | 'workflow-curl-pipe-shell'
    | 'workflow-tls-disabled'
    | 'workflow-obfuscated-pipe'
    | 'workflow-ssh-mitm'
    | 'workflow-self-hosted-pr'
    | 'workflow-plaintext-http-download'
  message: string
}

export interface WorkflowsCheckSummary {
  ok: boolean
  checkedWorkflows: number
  violations: WorkflowViolation[]
}

const USES_RE = /^\s*(?:-\s*)?uses\s*:\s*['"]?([^'"#\s]+)['"]?/u
const FULL_SHA_RE = /^[a-f0-9]{40}$/u
const PR_TARGET_RE = /\bpull_request_target\b/u
const PR_HEAD_REF_RE = /github\.event\.pull_request\.head\.(?:sha|ref)/u
const WRITE_ALL_PERMS_RE = /^\s*permissions\s*:\s*['"]?write-all['"]?\s*(?:#.*)?$/u
const RUN_FIELD_RE = /^(\s*)(?:-\s*)?run\s*:\s*(.*)$/u
const UNTRUSTED_EXPR_RE =
  /\$\{\{\s*(?:github\.head_ref|github\.event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label))|comment\.body|review\.body|discussion\.(?:title|body)|head_commit\.message|commits\[[^\]]*\]\.message))\s*\}\}/u
const WORKFLOW_CURL_PIPE_RE =
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const WORKFLOW_TLS_DISABLE_RE =
  /\bNODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0\b|\bcurl\b[^\n]*(?:\s-k(?:\s|$)|\s--insecure\b)/u
const WORKFLOW_OBFUSCATED_PIPE_RE =
  /\bbase64\b[^\n|]*(?:-d|-D|--decode)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const WORKFLOW_SSH_MITM_RE = /\bStrictHostKeyChecking\s*=\s*no\b/iu
const WORKFLOW_PR_EVENT_RE = /\bpull_request(?:_target)?\b/u
const WORKFLOW_SELF_HOSTED_RE = /^\s*runs-on\s*:[^\n]*\bself-hosted\b/iu
const WORKFLOW_HTTP_DOWNLOAD_RE =
  /\b(?:curl|wget)\b[^\n]*http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

const SHA_LABEL_COMMENT_RE = /#\s*\S+/u
const DOCKER_SHA256_RE = /@sha256:[a-f0-9]{64}$/u

function checkActionUsesLine(
  relFile: string,
  line: string,
  lineNumber: number,
): WorkflowViolation | undefined {
  const usesMatch = USES_RE.exec(line)
  const target = usesMatch?.[1]
  if (!target || target.startsWith('./')) {
    return undefined
  }
  if (target.startsWith('docker://')) {
    if (/:latest$/u.test(target) || (!DOCKER_SHA256_RE.test(target) && !target.includes(':'))) {
      return {
        file: relFile,
        line: lineNumber,
        rule: 'unpinned-docker-image',
        message: `Docker action "${target}" uses an unpinned or :latest reference; pin a version tag or @sha256 digest.`,
      }
    }
    return undefined
  }
  const atIndex = target.lastIndexOf('@')
  const ref = atIndex >= 0 ? target.slice(atIndex + 1) : ''
  if (!FULL_SHA_RE.test(ref)) {
    return {
      file: relFile,
      line: lineNumber,
      rule: 'unpinned-action-ref',
      message: `Action "${target}" is not pinned to a 40-character commit SHA.`,
    }
  }
  if (!SHA_LABEL_COMMENT_RE.test(line)) {
    return {
      file: relFile,
      line: lineNumber,
      rule: 'unlabelled-action-sha',
      message: `SHA-pinned action "${target}" must carry a trailing version/label comment (for example, "# v4").`,
    }
  }
  return undefined
}

function checkRunTemplateInjection(
  relFile: string,
  lines: readonly string[],
): WorkflowViolation[] {
  const violations: WorkflowViolation[] = []
  let runBlockIndent = -1

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const trimmed = line.trim()
    if (runBlockIndent >= 0) {
      const indent = line.length - line.trimStart().length
      if (trimmed.length > 0 && indent <= runBlockIndent) {
        runBlockIndent = -1
      } else if (UNTRUSTED_EXPR_RE.test(line)) {
        violations.push({
          file: relFile,
          line: index + 1,
          rule: 'workflow-template-injection',
          message:
            'Untrusted GitHub event expression interpolated directly in a run: block; pass it through env: instead.',
        })
        continue
      } else {
        continue
      }
    }

    const runMatch = RUN_FIELD_RE.exec(line)
    if (!runMatch) {
      continue
    }
    const rest = runMatch[2]!.trim()
    if (/^[|>][+-]?\d*(?:\s*#.*)?$/u.test(rest)) {
      runBlockIndent = runMatch[1]!.length
    } else if (UNTRUSTED_EXPR_RE.test(rest)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'workflow-template-injection',
        message:
          'Untrusted GitHub event expression interpolated directly in run:; pass it through env: instead.',
      })
    }
  }
  return violations
}

export function checkWorkflowText(
  relFile: string,
  yamlText: string,
): WorkflowViolation[] {
  const lines = yamlText.split('\n')
  const violations: WorkflowViolation[] = []
  let hasPermissions = false
  let hasPrTarget = false
  let hasPrEvent = false
  let selfHostedLine = 0
  let prHeadCheckoutLine = 0

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    if (/^permissions\s*:/u.test(line)) {
      hasPermissions = true
    }
    if (WRITE_ALL_PERMS_RE.test(line)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'broad-write-permissions',
        message:
          'Workflow grants "permissions: write-all"; declare explicit least-privilege permissions instead.',
      })
    }
    const isComment = line.trimStart().startsWith('#')
    if (!isComment && PR_TARGET_RE.test(line)) {
      hasPrTarget = true
    }
    if (!isComment && WORKFLOW_PR_EVENT_RE.test(line)) {
      hasPrEvent = true
    }
    if (!isComment && WORKFLOW_SELF_HOSTED_RE.test(line)) {
      selfHostedLine = index + 1
    }
    if (!isComment && WORKFLOW_HTTP_DOWNLOAD_RE.test(line)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'workflow-plaintext-http-download',
        message:
          'Downloading remote content over plaintext http:// with curl/wget in CI is forbidden; use https://.',
      })
    }
    if (!isComment && PR_HEAD_REF_RE.test(line)) {
      prHeadCheckoutLine = index + 1
    }
    if (!isComment && WORKFLOW_CURL_PIPE_RE.test(line)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'workflow-curl-pipe-shell',
        message:
          'Piping curl/wget directly into sh/bash in a GitHub Actions workflow is forbidden.',
      })
    }
    if (!isComment && WORKFLOW_TLS_DISABLE_RE.test(line)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'workflow-tls-disabled',
        message:
          'Disabling TLS verification (`NODE_TLS_REJECT_UNAUTHORIZED=0` or `curl -k/--insecure`) in CI is forbidden.',
      })
    }
    if (!isComment && WORKFLOW_OBFUSCATED_PIPE_RE.test(line)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'workflow-obfuscated-pipe',
        message:
          'Piping base64-decoded payload directly into sh/bash in CI is forbidden.',
      })
    }
    if (!isComment && WORKFLOW_SSH_MITM_RE.test(line)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'workflow-ssh-mitm',
        message:
          'Disabling SSH host-key verification (`StrictHostKeyChecking=no`) in CI is forbidden.',
      })
    }
    const usesViolation = checkActionUsesLine(relFile, line, index + 1)
    if (usesViolation) {
      violations.push(usesViolation)
    }
  }

  violations.push(...checkRunTemplateInjection(relFile, lines))

  if (!hasPermissions) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'missing-permissions-block',
      message:
        'Workflow is missing a top-level permissions: block (declare least privilege explicitly).',
    })
  }
  if (hasPrTarget && prHeadCheckoutLine > 0) {
    violations.push({
      file: relFile,
      line: prHeadCheckoutLine,
      rule: 'unsafe-pull-request-target-checkout',
      message:
        'Workflow combines pull_request_target with untrusted PR head ref checkout.',
    })
  }
  if (hasPrEvent && selfHostedLine > 0) {
    violations.push({
      file: relFile,
      line: selfHostedLine,
      rule: 'workflow-self-hosted-pr',
      message:
        'Running a self-hosted runner on untrusted pull_request/pull_request_target events risks persistent host compromise.',
    })
  }

  return violations
}

export function checkWorkflows(
  rootDir = REPO_ROOT,
  workflowsRelDir = '.github/workflows',
): WorkflowsCheckSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const normalizedDir = toPosix(workflowsRelDir).replace(/\/+$/u, '')
  let relFiles: string[]
  if (index) {
    relFiles = (index.dirChildren.get(normalizedDir) ?? [])
      .filter(
        item => item.base.endsWith('.yml') || item.base.endsWith('.yaml'),
      )
      .map(item => item.rel)
      .toSorted()
  } else {
    const absDir = path.resolve(rootDir, workflowsRelDir)
    if (!existsSync(absDir)) {
      return { ok: true, checkedWorkflows: 0, violations: [] }
    }
    relFiles = readdirSync(absDir)
      .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))
      .toSorted()
      .map(name => (normalizedDir ? `${normalizedDir}/${name}` : name))
  }
  const cleanScope = openCleanBlobScope(rootDir, index, 'workflows')
  const violations: WorkflowViolation[] = []
  for (const relFile of relFiles) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkWorkflowText(relFile, readTextCached(rootDir, relFile))
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    checkedWorkflows: relFiles.length,
    violations,
  }
}

export function runCheckWorkflowsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkWorkflows(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Workflows check passed (${summary.checkedWorkflows} workflow(s) verified).`,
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
    'Verify GitHub Actions workflows pin third-party actions to 40-char SHAs and declare least-privilege permissions',
  help: 'Usage: node check-workflows.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckWorkflowsCli, meta)
}
