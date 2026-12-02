#!/usr/bin/env node
/**
 * @file Enforce Helm `Chart.yaml` hygiene across root `Chart.yaml` and
 *   `charts/<chart>/Chart.yaml` when present: require `apiVersion: v2`,
 *   non-empty `name`, semver `version`, and HTTPS-only repository URLs.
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

export interface HelmChartViolation {
  file: string
  line: number
  rule:
    | 'helm-invalid-api-version'
    | 'helm-missing-name'
    | 'helm-invalid-version'
    | 'helm-plaintext-repo'
  message: string
}

export interface HelmChartsSummary {
  ok: boolean
  checkedCharts: number
  violations: HelmChartViolation[]
}

const SEMVER_LINE_RE =
  /^version\s*:\s*['"]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?['"]?\s*(?:#.*)?$/u
const PLAINTEXT_REPO_RE =
  /^repository\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu

export function checkHelmChartText(
  relPath: string,
  text: string,
): HelmChartViolation[] {
  const violations: HelmChartViolation[] = []
  const lines = text.split('\n')
  let hasApiV2 = false
  let hasName = false
  let hasValidVersion = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (/^apiVersion\s*:\s*['"]?v2['"]?\s*(?:#.*)?$/u.test(trimmed)) {
      hasApiV2 = true
    }
    if (/^name\s*:\s*['"]?[a-zA-Z0-9._-]+['"]?\s*(?:#.*)?$/u.test(trimmed)) {
      hasName = true
    }
    if (SEMVER_LINE_RE.test(trimmed)) {
      hasValidVersion = true
    }
    if (PLAINTEXT_REPO_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'helm-plaintext-repo',
        message:
          'Helm dependency repository uses plaintext http:// URL; use https:// or oci://.',
      })
    }
  }
  if (!hasApiV2) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'helm-invalid-api-version',
      message: `${relPath} must declare \`apiVersion: v2\`.`,
    })
  }
  if (!hasName) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'helm-missing-name',
      message: `${relPath} must declare a non-empty chart \`name:\`.`,
    })
  }
  if (!hasValidVersion) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'helm-invalid-version',
      message: `${relPath} must declare a semver \`version:\`.`,
    })
  }
  return violations
}

export function checkHelmCharts(rootDir = REPO_ROOT): HelmChartsSummary {
  const files: string[] = []
  if (hasRepoFile(rootDir, 'Chart.yaml')) {
    files.push('Chart.yaml')
  }
  collectFiles(
    rootDir,
    path.resolve(rootDir, 'charts'),
    rel => /(?:^|\/)Chart\.yaml$/u.test(rel),
    files,
    true,
  )
  const unique = [...new Set(files.map(toPosix))].toSorted()
  const violations: HelmChartViolation[] = []
  for (const relFile of unique) {
    violations.push(
      ...checkHelmChartText(relFile, readTextCached(rootDir, relFile)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedCharts: unique.length,
    violations,
  }
}

export function runCheckHelmChartsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkHelmCharts(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Helm charts check passed (${summary.checkedCharts} chart(s) verified).`,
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
    'Validate Helm Chart.yaml files declare apiVersion: v2, name, semver version, and HTTPS/OCI repositories',
  help: 'Usage: node check-helm-chart.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckHelmChartsCli, meta)
}
