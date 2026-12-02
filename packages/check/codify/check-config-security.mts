#!/usr/bin/env node
/**
 * @file Enforce security hygiene on `.config/fetch-allowlist.json` and
 *   `.config/external-tools.json`:
 *
 *   - Block bare `*` or single-TLD wildcards (`*.com`, `*.io`, etc.) and
 *     plaintext `http://` entries in `fetch-allowlist.json`.
 *   - Require a non-empty `reason` on every `hosts[]` entry.
 *   - Block `"latest"` versions and plaintext `http://` URLs in
 *     `external-tools.json`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ConfigSecurityViolation {
  file: string
  rule:
    | 'config-invalid-json'
    | 'allowlist-broad-wildcard'
    | 'allowlist-plaintext-http'
    | 'allowlist-missing-reason'
    | 'external-tool-latest-version'
    | 'external-tool-plaintext-url'
  target: string
  message: string
}

export interface ConfigSecuritySummary {
  ok: boolean
  checkedFiles: number
  violations: ConfigSecurityViolation[]
}

const BROAD_WILDCARD_RE = /^\*(?:\.[a-z]{2,6})?$/iu
const PLAINTEXT_HTTP_RE = /^http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkDomainEntry(
  relPath: string,
  domain: string,
  violations: ConfigSecurityViolation[],
): void {
  const trimmed = domain.trim()
  if (BROAD_WILDCARD_RE.test(trimmed)) {
    violations.push({
      file: relPath,
      rule: 'allowlist-broad-wildcard',
      target: trimmed,
      message: `Overly broad wildcard "${trimmed}" in fetch allowlist is forbidden.`,
    })
  }
  if (PLAINTEXT_HTTP_RE.test(trimmed)) {
    violations.push({
      file: relPath,
      rule: 'allowlist-plaintext-http',
      target: trimmed,
      message: `Plaintext http:// entry "${trimmed}" in fetch allowlist is forbidden.`,
    })
  }
}

export function checkFetchAllowlistText(
  rawText: string,
  relPath = '.config/fetch-allowlist.json',
): ConfigSecurityViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'config-invalid-json',
        target: relPath,
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'config-invalid-json',
        target: relPath,
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const violations: ConfigSecurityViolation[] = []
  if (Array.isArray(parsed['allowDomains'])) {
    for (const d of parsed['allowDomains']) {
      if (typeof d === 'string') {
        checkDomainEntry(relPath, d, violations)
      }
    }
  }
  if (Array.isArray(parsed['hosts'])) {
    for (const entry of parsed['hosts']) {
      if (!isRecord(entry)) {
        continue
      }
      const host = typeof entry['host'] === 'string' ? entry['host'].trim() : ''
      if (host) {
        checkDomainEntry(relPath, host, violations)
      }
      const reason =
        typeof entry['reason'] === 'string' ? entry['reason'].trim() : ''
      if (!reason) {
        violations.push({
          file: relPath,
          rule: 'allowlist-missing-reason',
          target: host || '<unnamed>',
          message: `Fetch allowlist host "${host || '<unnamed>'}" must document a non-empty "reason".`,
        })
      }
    }
  }
  return violations
}

export function checkExternalToolsText(
  rawText: string,
  relPath = '.config/external-tools.json',
): ConfigSecurityViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relPath,
        rule: 'config-invalid-json',
        target: relPath,
        message: `Invalid JSON in "${relPath}": ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        file: relPath,
        rule: 'config-invalid-json',
        target: relPath,
        message: `"${relPath}" root must be a JSON object.`,
      },
    ]
  }
  const tools = isRecord(parsed['tools']) ? parsed['tools'] : {}
  const violations: ConfigSecurityViolation[] = []
  for (const [name, cfg] of Object.entries(tools)) {
    if (!isRecord(cfg)) {
      continue
    }
    if (
      typeof cfg['version'] === 'string' &&
      cfg['version'].trim().toLowerCase() === 'latest'
    ) {
      violations.push({
        file: relPath,
        rule: 'external-tool-latest-version',
        target: name,
        message: `External tool "${name}" uses unpinned version "latest"; pin an explicit version.`,
      })
    }
    for (const val of Object.values(cfg)) {
      if (typeof val === 'string' && PLAINTEXT_HTTP_RE.test(val.trim())) {
        violations.push({
          file: relPath,
          rule: 'external-tool-plaintext-url',
          target: name,
          message: `External tool "${name}" references plaintext http:// URL "${val.trim()}".`,
        })
      }
    }
  }
  return violations
}

export function checkConfigSecurity(
  rootDir = REPO_ROOT,
): ConfigSecuritySummary {
  const violations: ConfigSecurityViolation[] = []
  let checkedFiles = 0
  if (hasRepoFile(rootDir, '.config/fetch-allowlist.json')) {
    checkedFiles += 1
    violations.push(
      ...checkFetchAllowlistText(
        readTextCached(rootDir, '.config/fetch-allowlist.json'),
      ),
    )
  }
  if (hasRepoFile(rootDir, '.config/external-tools.json')) {
    checkedFiles += 1
    violations.push(
      ...checkExternalToolsText(
        readTextCached(rootDir, '.config/external-tools.json'),
      ),
    )
  }

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckConfigSecurityCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkConfigSecurity(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Config security check passed (${summary.checkedFiles} config file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file} (${v.target}): ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .config/fetch-allowlist.json and .config/external-tools.json security policies',
  help: 'Usage: node check-config-security.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckConfigSecurityCli, meta)
}
