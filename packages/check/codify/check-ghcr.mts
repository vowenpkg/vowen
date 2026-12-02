#!/usr/bin/env node
/**
 * @file Enforce GitHub Container Registry (GHCR) package URL and OCI
 *   annotation hygiene:
 *
 *   - Never append `/settings` to `/packages/container/package/{encoded-name}` or
 *     `/pkgs/container/{encoded-name}`.
 *   - Percent-encode nested package slashes (`%2F`) instead of raw `/`.
 *   - Every `oras push` in `.github/workflows/*.yml` carries
 *     `org.opencontainers.image.title` and
 *     `org.opencontainers.image.description`.
 */

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
} from './shared.mts'

export interface GhcrViolation {
  file: string
  line: number
  rule:
    | 'ghcr-package-settings-suffix'
    | 'ghcr-unescaped-nested-package-url'
    | 'ghcr-oras-missing-title'
    | 'ghcr-oras-missing-description'
  message: string
  fixCommand?: string
}

export interface GhcrSummary {
  ok: boolean
  scannedFiles: number
  violations: GhcrViolation[]
}

const GHCR_SETTINGS_SUFFIX_RE =
  /https?:\/\/github\.com\/(?:(?:orgs|users)\/[^/\s'")`]+\/packages\/container\/package\/[^/\s'")`]+\/settings|[^/\s'")`]+\/[^/\s'")`]+\/pkgs\/container\/[^/\s'")`]+\/settings)\b/u
const GHCR_UNESCAPED_NESTED_RE =
  /https?:\/\/github\.com\/(?:orgs|users)\/[^/\s'")`]+\/packages\/container\/package\/(?!settings\b)[^/\s'")`]+\/(?!settings\b)[^/\s'")`]+/u
const SCANNED_EXT_RE = /\.(?:mts|ts|mjs|js|md|yml|yaml)$/u
const WORKFLOW_FILE_RE = /^\.github\/workflows\/.+\.ya?ml$/u
const ORAS_PUSH_RE =
  /(?:\boras\b.*\bpush\b|"\$(?:ORAS_BIN|RUNNER_TEMP\/oras)"\s+push\b)/u

export function isGhcrScannedFile(relPath: string): boolean {
  return (
    SCANNED_EXT_RE.test(relPath) &&
    !relPath.endsWith('.test.mts') &&
    !relPath.includes('.generated.') &&
    relPath !== 'packages/check/codify/check-ghcr.mts'
  )
}

export function checkOrasWorkflowText(
  relPath: string,
  text: string,
): GhcrViolation[] {
  if (!WORKFLOW_FILE_RE.test(relPath)) {
    return []
  }
  const violations: GhcrViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (!ORAS_PUSH_RE.test(line)) {
      continue
    }
    let block = line
    let cursor = index
    while (block.trimEnd().endsWith('\\') && cursor + 1 < length) {
      cursor += 1
      block += `\n${lines[cursor]!}`
    }
    if (block.includes('ghcr-url-ignore')) {
      index = cursor
      continue
    }
    if (!block.includes('org.opencontainers.image.title=')) {
      violations.push({
        file: relPath,
        line: index + 1,
        message:
          'GHCR `oras push` must include `org.opencontainers.image.title=` annotation.',
        rule: 'ghcr-oras-missing-title',
      })
    }
    if (!block.includes('org.opencontainers.image.description=')) {
      violations.push({
        file: relPath,
        line: index + 1,
        message:
          'GHCR `oras push` must include `org.opencontainers.image.description=` annotation.',
        rule: 'ghcr-oras-missing-description',
      })
    }
    index = cursor
  }
  return violations
}

export function checkGhcrText(relPath: string, text: string): GhcrViolation[] {
  if (!isGhcrScannedFile(relPath)) {
    return []
  }
  const hasContainer = text.includes('container/')
  const isWorkflow = WORKFLOW_FILE_RE.test(relPath)
  const hasOras = isWorkflow && text.includes('oras')
  if (!hasContainer && !hasOras) {
    return []
  }
  const violations: GhcrViolation[] = []
  if (hasContainer) {
    const lines = text.split('\n')
    for (let index = 0, { length } = lines; index < length; index += 1) {
      const line = lines[index]!
      if (line.includes('ghcr-url-ignore')) {
        continue
      }
      if (GHCR_SETTINGS_SUFFIX_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          message:
            'GHCR settings URLs use /orgs/{owner}/packages/container/{encoded}/settings or /users/{owner}/packages/container/{encoded}/settings — never /package/.../settings or /pkgs/container/.../settings.',
          rule: 'ghcr-package-settings-suffix',
        })
        continue
      }
      if (GHCR_UNESCAPED_NESTED_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          message:
            'GHCR nested container package URL must percent-encode slashes (`%2F`).',
          rule: 'ghcr-unescaped-nested-package-url',
        })
      }
    }
  }
  if (hasOras) {
    violations.push(...checkOrasWorkflowText(relPath, text))
  }
  return violations
}

export function checkGhcr(rootDir = REPO_ROOT): GhcrSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  collectFiles(rootDir, rootDir, isGhcrScannedFile, files)
  const blobScope = openCleanBlobScope(rootDir, index, 'ghcr')
  const violations: GhcrViolation[] = []
  for (const relPath of files.toSorted()) {
    if (blobScope?.isClean(relPath)) {
      continue
    }
    const text = readTextCached(rootDir, relPath)
    const fileViolations = checkGhcrText(relPath, text)
    if (fileViolations.length === 0) {
      blobScope?.markClean(relPath)
    } else {
      violations.push(...fileViolations)
    }
  }
  blobScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    violations: violations.map(v => ({
      fixCommand: 'node scripts/github/ghcr-audit.mts',
      ...v,
    })),
  }
}

export function runGhcrCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkGhcr(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, undefined, 2))
  } else if (!summary.ok) {
    for (const v of summary.violations) {
      console.error(`${v.file}:${v.line}: [${v.rule}] ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that GHCR container package URLs and oras push annotations follow Vowen rules',
  help: 'Usage: node packages/check/codify/check-ghcr.mts [--json]',
  intents: ['check ghcr'],
  json: 'result',
}

/* c8 ignore start */
if (isMainModule(import.meta.url)) {
  runMain(() => {
    process.exitCode = runGhcrCli(process.argv.slice(2), REPO_ROOT)
  }, SCRIPT_META)
}
/* c8 ignore stop */
