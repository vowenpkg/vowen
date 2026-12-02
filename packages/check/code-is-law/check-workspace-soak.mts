#!/usr/bin/env node
/**
 * @file Enforce pnpm-workspace.yaml minimumReleaseAgeExclude hygiene: flag
 *   expired dated exclusions, duplicate entries, and stale excluded versions
 *   no longer present in pnpm-lock.yaml.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'
import { readFlagValue } from './shared.mts'

export interface SoakExcludeEntry {
  raw: string
  pkgName: string
  versions: string[]
  line: number
  removableDate?: string
}

export interface WorkspaceSoakViolation {
  rule: 'expired-soak-exclude' | 'duplicate-soak-exclude' | 'stale-soak-version'
  line: number
  entry: string
  message: string
}

export interface WorkspaceSoakSummary {
  ok: boolean
  present: boolean
  checkedEntries: number
  violations: WorkspaceSoakViolation[]
}

const REMOVABLE_RE = /removable:\s*(\d{4}-\d{2}-\d{2})/u
const ENTRY_LINE_RE = /^\s{2}-\s+['"]?([^'"#\n]+?)['"]?\s*(?:#.*)?$/u

export function parseSoakExcludes(yamlText: string): SoakExcludeEntry[] {
  const lines = yamlText.split('\n')
  const entries: SoakExcludeEntry[] = []
  let inBlock = false
  let pendingRemovable: string | undefined

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    if (!inBlock) {
      if (/^minimumReleaseAgeExclude\s*:/u.test(line)) {
        inBlock = true
      }
      continue
    }
    if (line.length > 0 && !/^\s/u.test(line) && !line.startsWith('#')) {
      break
    }
    const remMatch = REMOVABLE_RE.exec(line)
    if (remMatch?.[1]) {
      pendingRemovable = remMatch[1]
      continue
    }
    const entryMatch = ENTRY_LINE_RE.exec(line)
    if (!entryMatch?.[1]) {
      if (line.trim() === '') {
        pendingRemovable = undefined
      }
      continue
    }
    const raw = entryMatch[1].trim()
    const atIndex = raw.lastIndexOf('@')
    if (atIndex <= 0) {
      pendingRemovable = undefined
      continue
    }
    const pkgName = raw.slice(0, atIndex)
    const versions = raw
      .slice(atIndex + 1)
      .split('||')
      .map(v => v.trim())
      .filter(Boolean)
    entries.push({
      raw,
      pkgName,
      versions,
      line: index + 1,
      ...(pendingRemovable ? { removableDate: pendingRemovable } : {}),
    })
    pendingRemovable = undefined
  }
  return entries
}

function extractLockfileSpecs(lockText: string): ReadonlySet<string> {
  const specs = new Set<string>()
  let start = 0
  while (start < lockText.length) {
    let end = lockText.indexOf('\n', start)
    if (end === -1) {
      end = lockText.length
    }
    const colon = lockText.indexOf(':', start)
    if (colon !== -1 && colon < end) {
      const at = lockText.indexOf('@', start)
      if (at !== -1 && at < colon) {
        let s = start
        while (
          s < colon &&
          (lockText.charCodeAt(s) === 32 || lockText.charCodeAt(s) === 9)
        ) {
          s += 1
        }
        let e = colon
        if (
          e > s &&
          (lockText.charCodeAt(s) === 39 || lockText.charCodeAt(s) === 34)
        ) {
          s += 1
        }
        if (
          e > s &&
          (lockText.charCodeAt(e - 1) === 39 ||
            lockText.charCodeAt(e - 1) === 34)
        ) {
          e -= 1
        }
        if (e > s) {
          specs.add(lockText.slice(s, e))
        }
      }
    }
    start = end + 1
  }
  return specs
}

export function checkWorkspaceSoak(
  rootDir = REPO_ROOT,
  options: { today?: string } = {},
): WorkspaceSoakSummary {
  const workspacePath = path.resolve(rootDir, 'pnpm-workspace.yaml')
  if (!existsSync(workspacePath)) {
    return { ok: true, present: false, checkedEntries: 0, violations: [] }
  }
  const today = options.today ?? new Date().toISOString().slice(0, 10)
  const yamlText = readTextCached(rootDir, 'pnpm-workspace.yaml')
  const entries = parseSoakExcludes(yamlText)
  if (entries.length === 0) {
    return { ok: true, present: true, checkedEntries: 0, violations: [] }
  }
  const lockPath = path.resolve(rootDir, 'pnpm-lock.yaml')
  const lockSpecs = existsSync(lockPath)
    ? extractLockfileSpecs(readTextCached(rootDir, 'pnpm-lock.yaml'))
    : undefined

  const seenSpecs = new Set<string>()
  const violations: WorkspaceSoakViolation[] = []

  for (const entry of entries) {
    if (entry.removableDate && entry.removableDate < today) {
      violations.push({
        rule: 'expired-soak-exclude',
        line: entry.line,
        entry: entry.raw,
        message: `Soak exclusion "${entry.raw}" passed its removable date (${entry.removableDate} < ${today}).`,
      })
    }
    for (const version of entry.versions) {
      const spec = `${entry.pkgName}@${version}`
      if (seenSpecs.has(spec)) {
        violations.push({
          rule: 'duplicate-soak-exclude',
          line: entry.line,
          entry: spec,
          message: `Duplicate minimumReleaseAgeExclude entry for "${spec}".`,
        })
      }
      seenSpecs.add(spec)
      if (
        lockSpecs &&
        !version.includes('*') &&
        !lockSpecs.has(spec)
      ) {
        violations.push({
          rule: 'stale-soak-version',
          line: entry.line,
          entry: spec,
          message: `Excluded version "${spec}" is not present in pnpm-lock.yaml; prune stale exclusion.`,
        })
      }
    }
  }

  return {
    ok: violations.length === 0,
    present: true,
    checkedEntries: entries.length,
    violations,
  }
}

export interface PruneSoakResult {
  changed: boolean
  removedCount: number
  updatedYaml: string
}

function formatExcludeLine(
  pkgName: string,
  versions: readonly string[],
): string {
  const joined = `${pkgName}@${versions.join(' || ')}`
  const needsQuote = pkgName.startsWith('@')
  return needsQuote ? `  - '${joined}'` : `  - ${joined}`
}

function filterActiveVersions(
  pkgName: string,
  versions: readonly string[],
  seenSpecs: Set<string>,
  lockSpecs: ReadonlySet<string> | undefined,
): { kept: string[]; removed: number } {
  const kept: string[] = []
  let removed = 0
  for (const version of versions) {
    const spec = `${pkgName}@${version}`
    const isDuplicate = seenSpecs.has(spec)
    const isStale =
      Boolean(lockSpecs) && !version.includes('*') && !lockSpecs!.has(spec)
    if (isDuplicate || isStale) {
      removed += 1
      continue
    }
    seenSpecs.add(spec)
    kept.push(version)
  }
  return { kept, removed }
}

function flushPendingComment(
  out: string[],
  state: { comment?: string; removable?: string },
): void {
  if (state.comment !== undefined) {
    out.push(state.comment)
    state.comment = undefined
    state.removable = undefined
  }
}

function pruneEntryLine(
  line: string,
  raw: string,
  atIndex: number,
  state: {
    out: string[]
    seenSpecs: Set<string>
    pending: { comment?: string; removable?: string }
    lockSpecs: ReadonlySet<string> | undefined
    today: string
  },
): number {
  if (state.pending.removable && state.pending.removable < state.today) {
    state.pending.comment = undefined
    state.pending.removable = undefined
    return 1
  }
  const pkgName = raw.slice(0, atIndex)
  const versions = raw
    .slice(atIndex + 1)
    .split('||')
    .map(v => v.trim())
    .filter(Boolean)
  const { kept, removed } = filterActiveVersions(
    pkgName,
    versions,
    state.seenSpecs,
    state.lockSpecs,
  )
  if (kept.length === 0) {
    state.pending.comment = undefined
    state.pending.removable = undefined
    return removed
  }
  flushPendingComment(state.out, state.pending)
  state.out.push(
    kept.length === versions.length ? line : formatExcludeLine(pkgName, kept),
  )
  return removed
}

export function pruneSoakExcludes(
  yamlText: string,
  lockText: string,
  options: { today?: string } = {},
): PruneSoakResult {
  const state = {
    out: [] as string[],
    seenSpecs: new Set<string>(),
    pending: {} as { comment?: string; removable?: string },
    lockSpecs: lockText ? extractLockfileSpecs(lockText) : undefined,
    today: options.today ?? new Date().toISOString().slice(0, 10),
  }
  let inBlock = false
  let removedCount = 0

  for (const line of yamlText.split('\n')) {
    if (!inBlock) {
      inBlock = /^minimumReleaseAgeExclude\s*:/u.test(line)
      state.out.push(line)
      continue
    }
    if (line.length > 0 && !/^\s/u.test(line) && !line.startsWith('#')) {
      inBlock = false
      flushPendingComment(state.out, state.pending)
      state.out.push(line)
      continue
    }
    const remMatch = REMOVABLE_RE.exec(line)
    if (remMatch?.[1]) {
      state.pending.comment = line
      state.pending.removable = remMatch[1]
      continue
    }
    const raw = ENTRY_LINE_RE.exec(line)?.[1]?.trim()
    const atIndex = raw ? raw.lastIndexOf('@') : -1
    if (!raw || atIndex <= 0) {
      flushPendingComment(state.out, state.pending)
      state.out.push(line)
      continue
    }
    removedCount += pruneEntryLine(line, raw, atIndex, state)
  }

  const updatedYaml = state.out.join('\n')
  return { changed: updatedYaml !== yamlText, removedCount, updatedYaml }
}

export function runCheckWorkspaceSoakCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const today = readFlagValue(args, '--today')
  if (args.includes('--prune')) {
    const workspacePath = path.resolve(rootDir, 'pnpm-workspace.yaml')
    if (!existsSync(workspacePath)) {
      return 0
    }
    const lockPath = path.resolve(rootDir, 'pnpm-lock.yaml')
    const lockText = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : ''
    const result = pruneSoakExcludes(
      readFileSync(workspacePath, 'utf8'),
      lockText,
      today ? { today } : {},
    )
    if (result.changed) {
      writeFileSync(workspacePath, result.updatedYaml, 'utf8')
    }
    if (args.includes('--json')) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            changed: result.changed,
            removedCount: result.removedCount,
          },
          null,
          2,
        ),
      )
    } else {
      console.log(
        `Pruned ${result.removedCount} expired/stale/duplicate soak exclusion(s).`,
      )
    }
    return 0
  }
  const summary = checkWorkspaceSoak(rootDir, today ? { today } : {})
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Workspace soak exclusions check passed (${summary.checkedEntries} entry/entries verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(
        `FAIL [${v.rule}] line ${v.line} (${v.entry}): ${v.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Verify pnpm-workspace.yaml minimumReleaseAgeExclude has no expired, duplicate, or stale lockfile entries',
  help: 'Usage: node check-workspace-soak.mts [--today YYYY-MM-DD] [--prune] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckWorkspaceSoakCli, meta)
}
