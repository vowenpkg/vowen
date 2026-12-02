#!/usr/bin/env node
/**
 * @file Enforce GitOps (Argo CD / Flux) manifest security hygiene under
 *   `argocd/`, `flux/`, and `gitops/`: forbid `insecure: true` / `skipVerify:
 *   true`, plaintext `http://` `repoURL` / `url`, and wildcard
 *   `clusterResourceWhitelist` (`group: '*'` + `kind: '*'`).
 */

import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { collectFiles, readTextCached } from './shared.mts'

export interface ArgoFluxViolation {
  file: string
  line: number
  rule:
    | 'gitops-tls-insecure'
    | 'gitops-plaintext-repo-url'
    | 'gitops-wildcard-cluster-whitelist'
  message: string
}

export interface ArgoFluxSummary {
  ok: boolean
  checkedFiles: number
  violations: ArgoFluxViolation[]
}

const TLS_INSECURE_RE = /\b(?:insecure|skipVerify)\s*:\s*true\b/u
const HTTP_REPO_RE =
  /\b(?:repoURL|url)\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

export function checkArgoFluxText(
  relFile: string,
  text: string,
): ArgoFluxViolation[] {
  const violations: ArgoFluxViolation[] = []
  const lines = text.split('\n')
  let sawWildcardGroup = false
  let wildcardKindLine = 0

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (TLS_INSECURE_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'gitops-tls-insecure',
        message:
          'Do not set insecure: true or skipVerify: true in Argo CD / Flux manifests.',
      })
    }
    if (HTTP_REPO_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'gitops-plaintext-repo-url',
        message: 'GitOps repoURL/url must use https:// or ssh.',
      })
    }
    if (/^(?:-\s*)?group\s*:\s*['"]\*['"]$/u.test(trimmed)) {
      sawWildcardGroup = true
    }
    if (/^(?:-\s*)?kind\s*:\s*['"]\*['"]$/u.test(trimmed)) {
      wildcardKindLine = lineNo
    }
  }
  if (sawWildcardGroup && wildcardKindLine > 0) {
    violations.push({
      file: relFile,
      line: wildcardKindLine,
      rule: 'gitops-wildcard-cluster-whitelist',
      message:
        'Scope clusterResourceWhitelist explicitly instead of group: "*" and kind: "*".',
    })
  }
  return violations
}

export function checkArgoFlux(rootDir = REPO_ROOT): ArgoFluxSummary {
  const files: string[] = []
  for (const dir of ['argocd', 'flux', 'gitops']) {
    collectFiles(
      rootDir,
      path.resolve(rootDir, dir),
      name => name.endsWith('.yml') || name.endsWith('.yaml'),
      files,
    )
  }
  const sortedFiles = files.toSorted()
  const violations: ArgoFluxViolation[] = []
  for (const rel of sortedFiles) {
    violations.push(...checkArgoFluxText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckArgoFluxCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkArgoFlux(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Argo CD / Flux check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Argo CD / Flux GitOps security (TLS verify, HTTPS repos, scoped clusterResourceWhitelist)',
  help: 'Usage: node check-argo-flux.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckArgoFluxCli, meta)
}
