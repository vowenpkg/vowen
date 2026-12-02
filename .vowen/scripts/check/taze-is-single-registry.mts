/*
 * @file Code-as-law for the taze single-registry posture, owner ruling:
 *   taze resolves versions via the CONFIGURED registry only — its
 *   fast-npm-meta hosted endpoint (the vetoed host imported below from the
 *   vowen denylist) is never network-allowed, anywhere. taze 20.0.1 routes
 *   through the configured registry natively, so no vowen patch carries the
 *   fix anymore; what stays enforced is the FORBIDDEN ENDPOINT gate:
 *
 *   no tracked file may carry the endpoint's host: not a firewall allowlist,
 *   not a workflow source, not a compiled lock. Exempt: this guard, its
 *   test, and the canonical vowen denylist module the FORBIDDEN_HOST constant
 *   is imported from. A CHANGELOG is exempt too (via isChangelogPath) —
 *   change-description prose names the host to record a fix, not to allow
 *   egress. Everything else is a violation.
 *
 *   Self-contained (git ls-files), so it syncs and runs identically in
 *   every member. Exit codes: 0 — no forbidden endpoint; 1 — a violation.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getNativeTriggerFiles } from '../checks/native-scanner.mts'
import { gitSync } from '../git/exec.mts'

import { TAZE_FAST_NPM_META_HOST } from '../../../packages/ai/catalog/hooks/vowen/shared/denied-domains.mts'
import { isChangelogPath } from '../release/changelog-path.mts'
import { isGeneratedHookArtifact } from '../lint/format-scope.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The vetoed fast-npm-meta host, imported from the canonical vowen denylist
// (_shared/denied-domains.mts) so the two enforcement points can never
// disagree on the string.
const FORBIDDEN_HOST = TAZE_FAST_NPM_META_HOST

// Paths where the host string may legitimately appear: this guard (live +
// template copies), its basename-matched test, and the canonical vowen
// denylist module the FORBIDDEN_HOST constant is imported from. A CHANGELOG
// is exempt too (via isChangelogPath) — change-description prose names the
// host to record a fix, not to allow egress. Everything else is a violation.
// Hook build outputs are exempt separately via isGeneratedHookArtifact: the
// bundler inlines the denylist module, so scanning a bundle re-reports the host
// its own constant is defined from.
// oxlint-disable-next-line vowen/require-regex-comment -- documented above
const EXEMPT_RE =
  /(?:^|\/)(?:\.claude\/hooks\/vowen\/_shared\/denied-domains\.mts|scripts\/vowen\/check\/taze-is-single-registry\.mts|taze-is-single-registry\.test\.mts)$/

export function trackedFiles(cwd: string): string[] {
  const result = gitSync(['ls-files', '-z'], { cwd })
  if (result.status !== 0) {
    return []
  }
  return String(result.stdout ?? '')
    .split('\0')
    .filter(Boolean)
}

/**
 * Tracked files carrying the forbidden host, exempt paths excluded. Exported
 * for tests (pure over the injected file list + reader).
 */
export function scanForForbiddenHost(
  files: readonly string[],
  readFile: (file: string) => string | undefined,
): string[] {
  const hits: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    if (
      EXEMPT_RE.test(file) ||
      isChangelogPath(file) ||
      isGeneratedHookArtifact(file)
    ) {
      continue
    }
    const content = readFile(file)
    if (content !== undefined && content.includes(FORBIDDEN_HOST)) {
      hits.push(file)
    }
  }
  return hits
}

export interface TazeRegistryOptions {
  cwd?: string | undefined
}

function candidateFilesForForbiddenHost(cwd: string): string[] {
  const result = gitSync(['grep', '-l', '-z', '-F', FORBIDDEN_HOST], { cwd })
  if (result.status !== 0) {
    return []
  }
  return String(result.stdout ?? '')
    .split('\0')
    .filter(Boolean)
}

export function main(options?: TazeRegistryOptions | undefined): void {
  const { cwd = '.' } = { __proto__: null, ...options } as TazeRegistryOptions
  // Implicit working directory: like dedup-patches-are-justified, this check
  // reads repo-relative paths from wherever the check runner invoked it (the
  // repo root in every runner; the e2e tests spawn it from a fixture dir).
  const findings: string[] = []

  const hits = scanForForbiddenHost(
    getNativeTriggerFiles('taze', cwd) ?? candidateFilesForForbiddenHost(cwd),
    file => {
      try {
        return readFileSync(path.join(cwd, file), 'utf8')
      } catch {
        // Unreadable, deleted mid-scan, submodule stub — nothing to scan.
        return undefined
      }
    },
  )
  for (let i = 0, { length } = hits; i < length; i += 1) {
    findings.push(
      `${hits[i]!}: contains the vetoed host \`${FORBIDDEN_HOST}\` — taze ` +
        'version resolution is registry-only; that endpoint is never ' +
        'network-allowed (no firewall allowlists, no workflow sources, no ' +
        'compiled locks). Remove or reword the reference.',
    )
  }

  if (findings.length > 0) {
    for (let i = 0, { length } = findings; i < length; i += 1) {
      logger.fail(`${findings[i]!}`)
    }
    logger.error('')
    logger.error(
      `${findings.length} taze single-registry violation${findings.length === 1 ? '' : 's'}.`,
    )
    process.exitCode = 1
    return
  }
  logger.log('taze is single-registry: no forbidden endpoint.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'taze resolves versions via the configured registry only - the vetoed fast-npm-meta endpoint never appears in a tracked file',
  help: `Usage: node .vowen/scripts/check/taze-is-single-registry.mts

Self-contained (git ls-files). syncs and runs identically in every member.
Exit 0 when no tracked file carries the vetoed endpoint host; exit 1 on a
violation.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
