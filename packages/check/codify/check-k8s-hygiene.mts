#!/usr/bin/env node
/**
 * @file Enforce Kubernetes manifest security hygiene across `k8s/`, `deploy/`,
 *   and `.kube/` YAML files when present: block `privileged: true`,
 *   `hostNetwork: true` / `hostPID: true`, `allowPrivilegeEscalation: true`,
 *   and unpinned `:latest` container images.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface K8sHygieneViolation {
  file: string
  line: number
  rule:
    | 'k8s-privileged-container'
    | 'k8s-host-namespace'
    | 'k8s-privilege-escalation'
    | 'k8s-latest-image'
  message: string
}

export interface K8sHygieneSummary {
  ok: boolean
  checkedFiles: number
  violations: K8sHygieneViolation[]
}

const PRIVILEGED_RE = /^privileged\s*:\s*true\b/iu
const HOST_NS_RE = /^(?:hostNetwork|hostPID|hostIPC)\s*:\s*true\b/iu
const ESCALATION_RE = /^allowPrivilegeEscalation\s*:\s*true\b/iu
const LATEST_IMAGE_RE =
  /^(?:-\s*)?image\s*:\s*['"]?[^\s'"]+:latest['"]?\s*(?:#.*)?$/iu

export function checkK8sManifestText(
  relPath: string,
  text: string,
): K8sHygieneViolation[] {
  const violations: K8sHygieneViolation[] = []
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (PRIVILEGED_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'k8s-privileged-container',
        message: 'Kubernetes `privileged: true` container is forbidden.',
      })
    }
    if (HOST_NS_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'k8s-host-namespace',
        message:
          'Kubernetes `hostNetwork`/`hostPID`/`hostIPC: true` is forbidden.',
      })
    }
    if (ESCALATION_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'k8s-privilege-escalation',
        message: 'Kubernetes `allowPrivilegeEscalation: true` is forbidden.',
      })
    }
    if (LATEST_IMAGE_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'k8s-latest-image',
        message:
          'Unpinned `:latest` Kubernetes container image is forbidden; pin a version or digest.',
      })
    }
  }
  return violations
}

export function checkK8sHygiene(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['k8s', 'deploy', '.kube'],
): K8sHygieneSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      rel => rel.endsWith('.yml') || rel.endsWith('.yaml'),
      files,
      true,
    )
  }
  const unique = [...new Set(files.map(toPosix))].toSorted()
  const violations: K8sHygieneViolation[] = []
  for (const relFile of unique) {
    violations.push(
      ...checkK8sManifestText(relFile, readTextCached(rootDir, relFile)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles: unique.length,
    violations,
  }
}

export function runCheckK8sHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkK8sHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Kubernetes hygiene check passed (${summary.checkedFiles} manifest(s) verified).`,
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
    'Validate Kubernetes manifests disallow privileged containers, host namespaces, privilege escalation, and :latest images',
  help: 'Usage: node check-k8s-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckK8sHygieneCli, meta)
}
