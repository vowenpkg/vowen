#!/usr/bin/env node
/**
 * @file Enforce Kubernetes Kustomize (`kustomization.yaml` / `.yml`) hygiene:
 *   forbid mutable `newTag: latest`, plaintext `http://` remote resources,
 *   inline secret `literals:` inside `secretGenerator`, and alpha plugins
 *   (`enableAlphaPlugins: true`).
 */

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface KustomizeViolation {
  file: string
  line: number
  rule:
    | 'kustomize-latest-tag'
    | 'kustomize-plaintext-http-resource'
    | 'kustomize-inline-secret-literal'
    | 'kustomize-alpha-plugins'
  message: string
}

export interface KustomizeSummary {
  ok: boolean
  checkedFiles: number
  violations: KustomizeViolation[]
}

export function checkKustomizeText(
  relFile: string,
  text: string,
): KustomizeViolation[] {
  const violations: KustomizeViolation[] = []
  const lines = text.split('\n')
  let inSecretGen = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const trimmed = raw.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (!/^\s/u.test(raw)) {
      inSecretGen = /^secretGenerator\s*:/u.test(trimmed)
    }
    if (/^(?:-\s*)?newTag\s*:\s*['"]?latest['"]?$/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'kustomize-latest-tag',
        message:
          'Pin Kustomize image newTag to an immutable version or digest instead of latest.',
      })
    }
    if (/\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'kustomize-plaintext-http-resource',
        message: 'Use https:// for remote Kustomize resources and bases.',
      })
    }
    if (inSecretGen && /^literals\s*:/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'kustomize-inline-secret-literal',
        message:
          'Avoid committing inline literals in Kustomize secretGenerator; use external secret managers.',
      })
    }
    if (/\benableAlphaPlugins\s*:\s*true\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'kustomize-alpha-plugins',
        message:
          'Do not enable Kustomize alpha plugins (enableAlphaPlugins: true).',
      })
    }
  }
  return violations
}

const KUSTOMIZE_NAMES = new Set(['kustomization.yaml', 'kustomization.yml'])

export function checkKustomizeConfig(rootDir = REPO_ROOT): KustomizeSummary {
  const files = discoverTargetFiles(rootDir, {
    kind: 'names',
    names: KUSTOMIZE_NAMES,
  })
  const violations: KustomizeViolation[] = []
  for (const rel of files) {
    violations.push(...checkKustomizeText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckKustomizeConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkKustomizeConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Kustomize check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Kustomize hygiene (no :latest newTag, HTTPS resources, no inline secretGenerator literals or alpha plugins)',
  help: 'Usage: node check-kustomize-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckKustomizeConfigCli, meta)
}
