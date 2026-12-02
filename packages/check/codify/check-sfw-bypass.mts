#!/usr/bin/env node
/**
 * @file Enforce `.config/sfw-bypass-list.txt` firewall bypass list hygiene
 *   when present: every non-comment entry must match `bypass:<valid-hostname>`
 *   (no wildcards, no plaintext `http://` schemes, no duplicates).
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface SfwBypassViolation {
  line: number
  rule: 'sfw-invalid-entry' | 'sfw-duplicate-entry'
  message: string
}

export interface SfwBypassSummary {
  ok: boolean
  present: boolean
  checkedEntries: number
  violations: SfwBypassViolation[]
}

const VALID_BYPASS_ENTRY_RE = /^bypass:[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u

export function checkSfwBypassText(text: string): {
  checkedEntries: number
  violations: SfwBypassViolation[]
} {
  const violations: SfwBypassViolation[] = []
  const seen = new Set<string>()
  const lines = text.split('\n')
  let checkedEntries = 0

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    checkedEntries += 1
    if (!VALID_BYPASS_ENTRY_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'sfw-invalid-entry',
        message: `Invalid SFW bypass entry "${trimmed}"; expected \`bypass:<lowercase-hostname>\` without wildcards or schemes.`,
      })
      continue
    }
    if (seen.has(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'sfw-duplicate-entry',
        message: `Duplicate SFW bypass entry "${trimmed}".`,
      })
    } else {
      seen.add(trimmed)
    }
  }
  return { checkedEntries, violations }
}

export function checkSfwBypass(rootDir = REPO_ROOT): SfwBypassSummary {
  if (!hasRepoFile(rootDir, '.config/sfw-bypass-list.txt')) {
    return { ok: true, present: false, checkedEntries: 0, violations: [] }
  }
  const { checkedEntries, violations } = checkSfwBypassText(
    readTextCached(rootDir, '.config/sfw-bypass-list.txt'),
  )
  return {
    ok: violations.length === 0,
    present: true,
    checkedEntries,
    violations,
  }
}

export function runCheckSfwBypassCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSfwBypass(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? `SFW bypass list check passed (${summary.checkedEntries} entry/entries verified).`
        : 'SFW bypass list check passed (no .config/sfw-bypass-list.txt present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(
        `FAIL [${v.rule}] .config/sfw-bypass-list.txt:${v.line}: ${v.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .config/sfw-bypass-list.txt entries use bypass:<hostname> syntax with no wildcards or duplicates',
  help: 'Usage: node check-sfw-bypass.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSfwBypassCli, meta)
}
