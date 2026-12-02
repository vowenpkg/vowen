#!/usr/bin/env node
/**
 * @file Enforce Prometheus configuration security (`prometheus.yml` / `.yaml`
 *   and `prometheus/`): forbid `insecure_skip_verify: true`, hardcoded inline
 *   `password:` / `bearer_token:` / `credentials:` (use `*_file:`), and
 *   non-localhost plaintext `http://` remote_write/remote_read URLs.
 */

import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, hasRepoFile, readTextCached } from './shared.mts'

export interface PrometheusViolation {
  file: string
  line: number
  rule:
    | 'prometheus-tls-skip-verify'
    | 'prometheus-plaintext-credential'
    | 'prometheus-plaintext-remote-url'
  message: string
}

export interface PrometheusConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: PrometheusViolation[]
}

const INLINE_CRED_RE =
  /^(?:password|bearer_token|credentials)\s*:\s*['"]?(?!\$)[^\s'"]+/iu
const HTTP_REMOTE_RE =
  /^url\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

export function checkPrometheusText(
  relFile: string,
  text: string,
): PrometheusViolation[] {
  const violations: PrometheusViolation[] = []
  const lines = text.split('\n')
  let inRemote = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const trimmed = raw.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (!/^\s/u.test(raw)) {
      inRemote = /^remote_(?:write|read)\s*:/u.test(trimmed)
    }
    if (/\binsecure_skip_verify\s*:\s*true\b/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'prometheus-tls-skip-verify',
        message:
          'Do not set insecure_skip_verify: true in Prometheus tls_config.',
      })
    }
    if (INLINE_CRED_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'prometheus-plaintext-credential',
        message:
          'Use password_file / bearer_token_file / credentials_file instead of inline secrets.',
      })
    }
    if (inRemote && HTTP_REMOTE_RE.test(trimmed.replace(/^-\s*/u, ''))) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'prometheus-plaintext-remote-url',
        message:
          'Use https:// for Prometheus remote_write / remote_read endpoints.',
      })
    }
  }
  return violations
}

export function checkPrometheusConfig(
  rootDir = REPO_ROOT,
): PrometheusConfigSummary {
  const files: string[] = []
  for (const name of ['prometheus.yml', 'prometheus.yaml']) {
    if (hasRepoFile(rootDir, name)) {
      files.push(name)
    }
  }
  collectFiles(
    rootDir,
    path.resolve(rootDir, 'prometheus'),
    name => name.endsWith('.yml') || name.endsWith('.yaml'),
    files,
  )
  const sortedFiles = files.toSorted()
  const violations: PrometheusViolation[] = []
  for (const rel of sortedFiles) {
    violations.push(...checkPrometheusText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckPrometheusConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPrometheusConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Prometheus config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Prometheus config security (TLS verify, *_file credentials, HTTPS remote_write/remote_read)',
  help: 'Usage: node check-prometheus-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckPrometheusConfigCli, meta)
}
