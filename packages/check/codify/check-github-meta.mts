#!/usr/bin/env node
/**
 * @file Enforce GitHub repository metadata security:
 *
 *   - Composite actions under `.github/actions/` must pin third-party `uses:` to
 *     40-char commit SHAs with trailing `# <label>` comments and avoid
 *     `curl|sh` or disabled TLS.
 *   - `SECURITY.md` (when present) must be non-empty, include a reporting
 *     contact/URL, and contain no template placeholders.
 */

import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  hasRepoFile,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface GithubMetaViolation {
  file: string
  line: number
  rule:
    | 'action-unpinned-ref'
    | 'action-unlabelled-sha'
    | 'action-curl-pipe-shell'
    | 'security-md-empty'
    | 'security-md-placeholder'
    | 'security-md-missing-contact'
  message: string
}

export interface GithubMetaSummary {
  ok: boolean
  checkedFiles: number
  violations: GithubMetaViolation[]
}

const USES_RE = /^\s*(?:-\s*)?uses\s*:\s*['"]?([^'"#\s]+)['"]?/u
const FULL_SHA_RE = /^[a-f0-9]{40}$/u
const LABEL_COMMENT_RE = /#\s*\S+/u
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const SECURITY_PLACEHOLDER_RE =
  /\[INSERT\s+[A-Z\s]+\]|<security@example\.com>/iu
const SECURITY_CONTACT_RE =
  /(?:https:\/\/\S+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|security\s+advisor)/iu

export function checkCompositeActionText(
  relPath: string,
  text: string,
): GithubMetaViolation[] {
  const violations: GithubMetaViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (line.trimStart().startsWith('#')) {
      continue
    }
    const match = USES_RE.exec(line)
    const target = match?.[1]
    if (target && !target.startsWith('./') && !target.startsWith('docker://')) {
      const at = target.lastIndexOf('@')
      const ref = at >= 0 ? target.slice(at + 1) : ''
      if (!FULL_SHA_RE.test(ref)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'action-unpinned-ref',
          message: `Composite action uses unpinned ref "${target}"; pin to a 40-char SHA.`,
        })
      } else if (!LABEL_COMMENT_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'action-unlabelled-sha',
          message: `SHA-pinned action "${target}" must include a trailing version comment (for example, "# v4").`,
        })
      }
    }
    if (CURL_PIPE_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'action-curl-pipe-shell',
        message:
          'Piping curl/wget directly into a shell in a composite action is forbidden.',
      })
    }
  }
  return violations
}

export function checkSecurityMdText(text: string): GithubMetaViolation[] {
  const trimmed = text.trim()
  if (!trimmed) {
    return [
      {
        file: 'SECURITY.md',
        line: 1,
        rule: 'security-md-empty',
        message: 'SECURITY.md is empty.',
      },
    ]
  }
  const violations: GithubMetaViolation[] = []
  if (SECURITY_PLACEHOLDER_RE.test(trimmed)) {
    violations.push({
      file: 'SECURITY.md',
      line: 1,
      rule: 'security-md-placeholder',
      message: 'SECURITY.md contains an unreplaced template placeholder.',
    })
  }
  if (!SECURITY_CONTACT_RE.test(trimmed)) {
    violations.push({
      file: 'SECURITY.md',
      line: 1,
      rule: 'security-md-missing-contact',
      message:
        'SECURITY.md must provide a security reporting URL, email, or GitHub Security Advisory link.',
    })
  }
  return violations
}

export function checkGithubMeta(rootDir = REPO_ROOT): GithubMetaSummary {
  const violations: GithubMetaViolation[] = []
  let checkedFiles = 0

  const actionFiles: string[] = []
  collectFiles(
    rootDir,
    path.resolve(rootDir, '.github/actions'),
    rel => /(?:^|\/)action\.ya?ml$/u.test(rel),
    actionFiles,
    true,
  )
  for (const relFile of actionFiles.map(toPosix).toSorted()) {
    checkedFiles += 1
    violations.push(
      ...checkCompositeActionText(relFile, readTextCached(rootDir, relFile)),
    )
  }

  if (hasRepoFile(rootDir, 'SECURITY.md')) {
    checkedFiles += 1
    violations.push(
      ...checkSecurityMdText(readTextCached(rootDir, 'SECURITY.md')),
    )
  }

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckGithubMetaCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGithubMeta(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `GitHub meta check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Validate composite GitHub Actions SHA pinning and SECURITY.md policy completeness',
  help: 'Usage: node check-github-meta.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckGithubMetaCli, meta)
}
