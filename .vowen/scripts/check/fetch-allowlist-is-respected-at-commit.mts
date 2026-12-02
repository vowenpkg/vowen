#!/usr/bin/env node
/**
 * @file `check --all` gate: assert no tracked shell / script / config file
 *   fetches from an off-allowlist CDN / host. The point-of-use
 *   `fetch-allowlist-is-respected-at-edit` blocks a Claude `curl`/`wget` at
 *   Bash time; this is the commit-time twin that catches a fetch baked into a
 *   committed file (a setup script, a CI step, a Dockerfile RUN). Both read the
 *   same `_shared/fetch-allowlist.mts` so the allowlist never drifts (code is
 *   law, DRY). Scans tracked text files for `http(s)://` URLs sitting on a
 *   fetch tool (`curl`/`wget`/`fetch`) and flags any whose host isn't
 *   allowlisted. The allowlist holds PUBLIC registries / CDNs only — an
 *   internal `*.svc.cluster.local` host is never on it, so a committed fetch to
 *   one is flagged, route it through the service client, don't allowlist it.
 *   Exit codes: 0 — every committed fetch targets an allowlisted host (or none
 *   found); 1 — at least one off-allowlist fetch is committed.
 */

import { runMain } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { gitSync } from '../git/exec.mts'
import { readFileSync } from 'node:fs'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { findDisallowedFetch } from '../../../packages/ai/catalog/hooks/vowen/shared/fetch-allowlist.mts'
import { getNativeTriggerFiles } from '../checks/native-scanner.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()

// Matches extensions corresponding to SCAN_GLOBS when prefiltered by vowen-scan.
const SCAN_EXT_RE =
  /(?:^|\/)(?:Dockerfile|[^/]+\.(?:sh|bash|zsh|mts|ts|mjs|js|yml|yaml|Dockerfile))$/

// Tracked text files worth scanning for a committed fetch. Shell / CI /
// container build steps are where a baked-in download lives.
const SCAN_GLOBS = [
  '*.sh',
  '*.bash',
  '*.zsh',
  '*.mts',
  '*.ts',
  '*.mjs',
  '*.js',
  '*.yml',
  '*.yaml',
  'Dockerfile',
  '*.Dockerfile',
]

export function trackedFiles(): string[] {
  const prefiltered = getNativeTriggerFiles('url-scheme', REPO_ROOT)
  if (prefiltered) {
    return prefiltered.filter(f => SCAN_EXT_RE.test(f))
  }
  const args = ['ls-files', '--', ...SCAN_GLOBS]
  const result = gitSync(args)
  if (result.status !== 0) {
    return []
  }
  const out =
    typeof result.stdout === 'string' ? result.stdout : String(result.stdout)
  return out.split(/\r?\n/).filter(Boolean)
}

export function main(): void {
  const offenders: Array<{ file: string; host: string; url: string }> = []
  const files = trackedFiles()
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!text.includes('://')) {
      continue
    }
    // Scan per line so a fetch command + its URL are seen together.
    const lines = text.split(/\r?\n/)
    for (let j = 0, llen = lines.length; j < llen; j += 1) {
      const line = lines[j]!
      if (!line.includes('://')) {
        continue
      }
      const hit = findDisallowedFetch(line, REPO_ROOT)
      if (hit) {
        offenders.push({ file, host: hit.host, url: hit.url })
      }
    }
  }

  if (offenders.length === 0) {
    logger.log(
      'fetch-allowlist: every committed fetch targets an allowlisted host.',
    )
    process.exitCode = 0
  } else {
    logger.error('')
    logger.error(
      `[fetch-allowlist] ${offenders.length} committed fetch(es) to off-allowlist hosts:`,
    )
    for (let i = 0, { length } = offenders; i < length; i += 1) {
      const o = offenders[i]!
      logger.fail(`  ${o.file}: ${o.host} (${o.url})`)
    }
    logger.substep(
      'Fetch from an allowlisted public registry/CDN, or add the host as a ' +
        '"fetch"-scoped entry in .config/fetch-allowlist.json ' +
        '(public hosts only — never an internal *.svc.cluster.local).',
    )
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks committed fetches against allowed hosts',
  help: 'Usage: node .vowen/scripts/check/fetch-allowlist-is-respected-at-commit.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
