#!/usr/bin/env node
/**
 * @file Safe, deterministic autofix engine for mechanical code-is-law
 *   violations: normalizes LF/slashes/duplicates in ignore files, prunes
 *   expired/stale/duplicate pnpm soak exclusions, syncs derived
 *   `allowDomains` in `.config/fetch-allowlist.json`, and refreshes stale
 *   `data/scripts-catalog.generated.json` when present.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_CATALOG_PATH,
  buildScriptCatalog,
  isCatalogCurrent,
  renderCatalogJson,
} from './catalog.mts'
import { pruneSoakExcludes } from './check-workspace-soak.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readFlagValue } from './shared.mts'

export interface FixAction {
  file: string
  fixer:
    | 'normalize-ignore-file'
    | 'prune-workspace-soak'
    | 'sync-fetch-allowlist'
    | 'refresh-script-catalog'
  applied: boolean
  detail: string
}

export interface AutofixSummary {
  ok: boolean
  dryRun: boolean
  changedCount: number
  actions: FixAction[]
}

const IGNORE_FILES = [
  '.gitignore',
  '.prettierignore',
  '.config/.prettierignore',
  '.dockerignore',
  '.npmignore',
]

export function normalizeIgnoreFileContent(raw: string): string {
  const lf = raw.replace(/\r\n/gu, '\n')
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of lf.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      out.push(line)
      continue
    }
    const normalized = trimmed.includes('\\')
      ? line.replace(/\\/gu, '/')
      : line
    const key = normalized.trim()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    out.push(normalized)
  }
  return out.join('\n')
}

function fixIgnoreFiles(
  rootDir: string,
  dryRun: boolean,
  actions: FixAction[],
): void {
  for (const rel of IGNORE_FILES) {
    const abs = path.resolve(rootDir, rel)
    if (!existsSync(abs)) {
      continue
    }
    const before = readFileSync(abs, 'utf8')
    const after = normalizeIgnoreFileContent(before)
    if (after !== before) {
      if (!dryRun) {
        writeFileSync(abs, after, 'utf8')
      }
      actions.push({
        file: rel,
        fixer: 'normalize-ignore-file',
        applied: !dryRun,
        detail: 'Normalized LF/slashes and deduplicated ignore patterns.',
      })
    }
  }
}

function fixWorkspaceSoak(
  rootDir: string,
  dryRun: boolean,
  today: string | undefined,
  actions: FixAction[],
): void {
  const wsPath = path.resolve(rootDir, 'pnpm-workspace.yaml')
  if (!existsSync(wsPath)) {
    return
  }
  const lockPath = path.resolve(rootDir, 'pnpm-lock.yaml')
  const lockText = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : ''
  const result = pruneSoakExcludes(
    readFileSync(wsPath, 'utf8'),
    lockText,
    today ? { today } : {},
  )
  if (result.changed) {
    if (!dryRun) {
      writeFileSync(wsPath, result.updatedYaml, 'utf8')
    }
    actions.push({
      file: 'pnpm-workspace.yaml',
      fixer: 'prune-workspace-soak',
      applied: !dryRun,
      detail: `Pruned ${result.removedCount} expired/stale/duplicate soak exclusion(s).`,
    })
  }
}

function fixFetchAllowlist(
  rootDir: string,
  dryRun: boolean,
  actions: FixAction[],
): void {
  const rel = '.config/fetch-allowlist.json'
  const abs = path.resolve(rootDir, rel)
  if (!existsSync(abs)) {
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(abs, 'utf8'))
  } catch {
    return
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return
  }
  const doc = parsed as Record<string, unknown>
  if (!Array.isArray(doc['hosts']) || !Array.isArray(doc['allowDomains'])) {
    return
  }
  const expected = [
    ...new Set(
      doc['hosts']
        .filter(
          (entry): entry is { host: string; scopes: string[] } =>
            Boolean(entry) &&
            typeof entry === 'object' &&
            typeof (entry as Record<string, unknown>)['host'] === 'string' &&
            Array.isArray((entry as Record<string, unknown>)['scopes']) &&
            ((entry as Record<string, unknown>)['scopes'] as unknown[]).includes(
              'runtime',
            ),
        )
        .map(entry => entry.host),
    ),
  ].toSorted()

  const actual = [
    ...new Set(
      doc['allowDomains'].filter((d): d is string => typeof d === 'string'),
    ),
  ].toSorted()

  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    const updated = { ...doc, allowDomains: expected }
    if (!dryRun) {
      writeFileSync(abs, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
    }
    actions.push({
      file: rel,
      fixer: 'sync-fetch-allowlist',
      applied: !dryRun,
      detail: 'Synchronized derived allowDomains with runtime-scoped hosts.',
    })
  }
}

function fixScriptCatalog(
  rootDir: string,
  dryRun: boolean,
  actions: FixAction[],
): void {
  const abs = path.resolve(rootDir, DEFAULT_CATALOG_PATH)
  if (!existsSync(abs)) {
    return
  }
  const existing = readFileSync(abs, 'utf8')
  const expected = renderCatalogJson(buildScriptCatalog(rootDir))
  if (!isCatalogCurrent(existing, expected, false)) {
    if (!dryRun) {
      writeFileSync(abs, expected, 'utf8')
    }
    actions.push({
      file: DEFAULT_CATALOG_PATH,
      fixer: 'refresh-script-catalog',
      applied: !dryRun,
      detail: 'Refreshed stale script catalog JSON.',
    })
  }
}

export function runSafeAutofixers(
  rootDir = REPO_ROOT,
  options: { dryRun?: boolean; today?: string } = {},
): AutofixSummary {
  const dryRun = Boolean(options.dryRun)
  const actions: FixAction[] = []
  fixIgnoreFiles(rootDir, dryRun, actions)
  fixWorkspaceSoak(rootDir, dryRun, options.today, actions)
  fixFetchAllowlist(rootDir, dryRun, actions)
  fixScriptCatalog(rootDir, dryRun, actions)
  return {
    ok: true,
    dryRun,
    changedCount: actions.length,
    actions,
  }
}

export function runAutofixCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const dryRun = args.includes('--dry-run')
  const today = readFlagValue(args, '--today')
  const summary = runSafeAutofixers(rootDir, { dryRun, today })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.changedCount === 0) {
    console.log('No safe autofixes needed.')
  } else {
    const verb = dryRun ? 'WOULD FIX' : 'FIXED'
    for (const action of summary.actions) {
      console.log(`${verb} [${action.fixer}] ${action.file}: ${action.detail}`)
    }
  }
  return 0
}

const meta: ScriptMeta = {
  describe:
    'Run safe mechanical code-is-law autofixers (ignore files, pnpm soak prune, fetch-allowlist sync, script catalog)',
  help: 'Usage: node fixers.mts [--dry-run] [--today YYYY-MM-DD] [--json]',
}

if (isMainModule(import.meta.url)) {
  runMain(runAutofixCli, meta)
}
