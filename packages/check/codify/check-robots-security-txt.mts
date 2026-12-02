#!/usr/bin/env node
/**
 * @file Enforce RFC 9116 `security.txt` and `robots.txt` hygiene: require
 *   `Contact:` and `Expires:` in `security.txt`, forbid plaintext `http://`
 *   URLs in `security.txt`, and flag sensitive secret/internal path leaks
 *   (`/.env`, `/.git`, `/admin`, `/internal/secrets`) or CRLF in `robots.txt`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface RobotsSecurityTxtViolation {
  file: string
  line: number
  rule:
    | 'security-txt-missing-contact'
    | 'security-txt-missing-expires'
    | 'security-txt-plaintext-http'
    | 'robots-sensitive-path-disclosure'
    | 'robots-crlf'
  message: string
}

export interface RobotsSecurityTxtSummary {
  ok: boolean
  checkedFiles: number
  violations: RobotsSecurityTxtViolation[]
}

const SECURITY_TXT_FILES = [
  '.well-known/security.txt',
  'public/.well-known/security.txt',
  'static/.well-known/security.txt',
]
const ROBOTS_TXT_FILES = [
  'robots.txt',
  'public/robots.txt',
  'static/robots.txt',
]
const SENSITIVE_ROBOTS_RE =
  /^(?:Disallow|Allow)\s*:\s*\/(?:\.env|\.git|wp-admin|phpmyadmin|admin\/|internal\/secrets)/iu

export function checkSecurityTxtText(
  relFile: string,
  text: string,
): RobotsSecurityTxtViolation[] {
  const violations: RobotsSecurityTxtViolation[] = []
  let hasContact = false
  let hasExpires = false
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const lineNo = index + 1
    if (/^Contact\s*:\s*\S+/iu.test(trimmed)) {
      hasContact = true
    }
    if (/^Expires\s*:\s*\d{4}-\d{2}-\d{2}T/iu.test(trimmed)) {
      hasExpires = true
    }
    if (/^[A-Za-z-]+\s*:\s*http:\/\//iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'security-txt-plaintext-http',
        message: 'RFC 9116 security.txt URLs must use https:// or mailto:.',
      })
    }
  }
  if (!hasContact) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'security-txt-missing-contact',
      message: `${relFile} must declare at least one Contact: field.`,
    })
  }
  if (!hasExpires) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'security-txt-missing-expires',
      message: `${relFile} must declare an ISO-8601 Expires: timestamp.`,
    })
  }
  return violations
}

export function checkRobotsTxtText(
  relFile: string,
  text: string,
): RobotsSecurityTxtViolation[] {
  const violations: RobotsSecurityTxtViolation[] = []
  if (text.includes('\r\n')) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'robots-crlf',
      message: `${relFile} contains CRLF line endings; normalize to LF.`,
    })
  }
  const lines = text.replace(/\r\n/gu, '\n').split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (SENSITIVE_ROBOTS_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: index + 1,
        rule: 'robots-sensitive-path-disclosure',
        message: `Avoid advertising sensitive paths ("${trimmed}") in public robots.txt.`,
      })
    }
  }
  return violations
}

export function checkRobotsSecurityTxt(
  rootDir = REPO_ROOT,
): RobotsSecurityTxtSummary {
  const violations: RobotsSecurityTxtViolation[] = []
  let checkedFiles = 0
  for (const rel of SECURITY_TXT_FILES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkSecurityTxtText(rel, readTextCached(rootDir, rel)))
  }
  for (const rel of ROBOTS_TXT_FILES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkRobotsTxtText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckRobotsSecurityTxtCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkRobotsSecurityTxt(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Robots/security.txt check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce RFC 9116 security.txt (Contact/Expires/HTTPS) and robots.txt hygiene',
  help: 'Usage: node check-robots-security-txt.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckRobotsSecurityTxtCli, meta)
}
