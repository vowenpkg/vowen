/*
 * @file Enforce `.claude/{agents,commands,hooks,skills}/` segmentation. Every
 *   entry in those four directories must live under `keel/<name>/` (when the
 *   keel template ships an entry with that name) or `repo/<name>/`
 *   everything else. Dangling top-level entries
 *   (`.claude/skills/<name>/SKILL.md` instead of
 *   `.claude/skills/vowen/<name>/SKILL.md`) are pre-segmentation leftovers and
 *   should be removed or rehomed. Why this matters: the keel cascade
 *   synth + hooks all key on the `keel/`-prefixed shape. Dangling top-level
 *   entries duplicate or shadow the canonical copy, breaking
 *   skill/command/agent/hook resolution in unpredictable ways. Past incident:
 *   2026-06-01 keel-wide audit found ~200 dangling entries across 10 repos —
 *   every keel repo had at least 18 duplicate top-level skill directories
 *   shadowing their `keel/<name>/` counterparts. Exceptions: `_shared/` (and
 *   any other `_`-prefixed name) is allowed at the top level — it's the
 *   documented internals folder. Behavior:
 *
 *   - Read mode (default): exit 1 with a per-entry report when dangling entries
 *     exist. Exit 0 when clean.
 *   - `--fix`: move each dangling entry into `keel/` (if its name is in the
 *     keel-canonical set) or `repo/`. Removes duplicates that already
 *     have a `keel/<name>/` counterpart. The keel template's keel set
 *     is read from `<keel>/template/.claude/<kind>/vowen/` at runtime
 *     when invoked from a keel repo. In a keel repo without a sibling
 *     keel checkout, the script falls back to a built-in list (kept in
 *     lockstep with the template via the keel cascade itself).
 */

import { getScriptLogger } from '../../process/script-output.mts'
import { existsSync, promises as fs, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeDelete } from '@fleet/lib-stable/fs/safe'

import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The two `.claude/<tier>/` directories that are deliberately EXEMPT from
 * `keel/`/`repo/` segmentation — never add them to `KINDS` below.
 *
 * Claude Code discovers `.claude/workflows/` and `.claude/output-styles/` by
 * walking up the directory tree and reading files directly inside each
 * `.claude/<tier>/` directory; it does not recurse into subdirectories. A
 * segmented `.claude/output-styles/vowen/x.md` (or the workflows equivalent)
 * is never found, so the workflow/style would silently disappear instead of
 * just failing to resolve. Docs:
 * https://code.claude.com/docs/en/output-styles
 * https://code.claude.com/docs/en/workflows.
 */
export const FLAT_TIERS: readonly string[] = ['output-styles', 'workflows']

interface KindSpec {
  // Directory name under `.claude/`.
  dir: 'agents' | 'commands' | 'hooks' | 'skills'
  // Are entries directories (true) or `.md` files (false)?
  entryIsDir: boolean
}

// `workflows` and `output-styles` are absent by design — see `FLAT_TIERS`
// above, not an oversight.
const KINDS: readonly KindSpec[] = [
  { dir: 'agents', entryIsDir: false },
  { dir: 'commands', entryIsDir: false },
  { dir: 'hooks', entryIsDir: true },
  { dir: 'skills', entryIsDir: true },
] as const

interface DanglingEntry {
  kind: KindSpec['dir']
  name: string
  // Absolute path of the dangling entry, dir or file.
  src: string
  // Resolution: 'dup-of-keel' | 'rehome-to-keel' | 'move-to-repo'.
  action: 'dup-of-keel' | 'rehome-to-keel' | 'move-to-repo'
  // Absolute destination (when action is rehome / move).
  dest?: string | undefined
}

/**
 * Read the keel template's `keel/<kind>/` set. Looks for a sibling
 * `keel/template/.claude/<kind>/vowen/` checkout first; falls back
 * to the BUILTIN_KEEL_SET below if the keel isn't reachable (e.g. in CI
 * where the keel repo is checked out alone).
 */
export function getKeelSet(kind: string): Set<string> {
  const candidates = [
    path.join(
      REPO_ROOT,
      '..',
      'keel',
      'template',
      '.claude',
      kind,
      'keel',
    ),
    path.join(
      REPO_ROOT,
      '..',
      '..',
      'keel',
      'template',
      '.claude',
      kind,
      'keel',
    ),
  ]
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const dir = candidates[i]!
    if (existsSync(dir)) {
      const entries = readdirSync(dir).filter(n => !n.startsWith('_'))
      return new Set(entries.map(n => n.replace(/\.md$/, '')))
    }
  }
  return new Set(BUILTIN_KEEL_SET[kind] ?? [])
}

/**
 * Built-in canonical set per kind. Kept in lockstep with the keel
 * template via the cascade itself — when a new keel skill/command/agent/hook
 * lands in `keel/template/.claude/<kind>/vowen/`, the cascade
 * re-syncs this file too. If you're editing this list by hand, you're probably
 * in the wrong place; add to the keel template instead.
 *
 * Snapshot at 2026-06-01.
 */
export const BUILTIN_KEEL_SET: Readonly<Record<string, readonly string[]>> = {
  agents: ['security-reviewer'],
  commands: [
    'audit-gha-settings',
    'fix',
    'looping-quality',
    'scanning-quality',
    'security-scan',
    'setup-security-tools',
    'squash-history',
    'update-coverage',
    'update-security',
  ],
  hooks: [],
  skills: [
    'agent-ci',
    'auditing-gha',
    'cascading-commits',
    'cleaning-ci',
    'driving-cursor-bugbot',
    'fix',
    'guarding-paths',
    'handing-off',
    'locking-down-agent-calls',
    'plugging-promise-race',
    'prose',
    'refreshing-history',
    'reviewing-code',
    'migrating-rule-packs',
    'running-test262',
    'looping-quality',
    'scanning-quality',
    'scanning-security',
    'squashing-history',
    'trimming-bundle',
    'updating',
    'updating-coverage',
    'updating-daily',
    'updating-lockstep',
    'updating-security',
    'managing-worktrees',
  ],
}

/**
 * Find every dangling entry under `.claude/<kind>/<name>/` (or `<name>.md` for
 * file-shaped kinds). An entry is dangling when its parent is the top-level
 * kind directory rather than `keel/` or `repo/`, and its name isn't a
 * `_`-prefixed internals folder.
 */
export function findDanglingEntries(repoRoot: string): DanglingEntry[] {
  const out: DanglingEntry[] = []
  for (const spec of KINDS) {
    const root = path.join(repoRoot, '.claude', spec.dir)
    if (!existsSync(root)) {
      continue
    }
    const keelSet = getKeelSet(spec.dir)
    for (const entry of readdirSync(root)) {
      if (entry.startsWith('_')) {
        continue
      }
      if (entry === 'keel' || entry === 'repo') {
        continue
      }
      const src = path.join(root, entry)
      const isDir = statSync(src).isDirectory()
      if (spec.entryIsDir && !isDir) {
        continue
      }
      if (!spec.entryIsDir && (isDir || !entry.endsWith('.md'))) {
        continue
      }
      const name = spec.entryIsDir ? entry : entry.replace(/\.md$/, '')
      const inKeel = keelSet.has(name)
      let action: DanglingEntry['action']
      let dest: string | undefined
      const keelDest = path.join(root, 'keel', entry)
      const repoDest = path.join(root, 'repo', entry)
      if (inKeel) {
        if (existsSync(keelDest)) {
          action = 'dup-of-keel'
        } else {
          action = 'rehome-to-keel'
          dest = keelDest
        }
      } else {
        action = 'move-to-repo'
        dest = repoDest
      }
      out.push({ kind: spec.dir, name, src, action, dest })
    }
  }
  return out
}

/**
 * Apply the fix for each dangling entry — `rm -rf` for `dup-of-keel`, `mv` for
 * `rehome-to-keel` / `move-to-repo`. Operates on the filesystem; commit + push
 * is the caller's job.
 */
export async function applyFix(
  entries: readonly DanglingEntry[],
): Promise<void> {
  for (const e of entries) {
    if (e.action === 'dup-of-keel') {
      await safeDelete(e.src)
      logger.log(`  rm ${path.relative(REPO_ROOT, e.src)}`)
      continue
    }
    if (e.dest === undefined) {
      continue
    }
    await fs.mkdir(path.dirname(e.dest), { recursive: true })
    await fs.rename(e.src, e.dest)
    logger.log(
      `  mv ${path.relative(REPO_ROOT, e.src)} -> ${path.relative(REPO_ROOT, e.dest)}`,
    )
  }
}

export function formatReport(entries: readonly DanglingEntry[]): string {
  if (entries.length === 0) {
    return ''
  }
  const lines: string[] = []
  lines.push('[agent/dirs-are-segmented] Dangling entries detected:')
  lines.push('')
  const byKind = new Map<string, DanglingEntry[]>()
  for (const e of entries) {
    const arr = byKind.get(e.kind) ?? []
    arr.push(e)
    byKind.set(e.kind, arr)
  }
  for (const [kind, kindEntries] of byKind) {
    lines.push(`  .claude/${kind}/:`)
    for (const e of kindEntries) {
      const annotation =
        e.action === 'dup-of-keel'
          ? '(duplicate of keel/; rm)'
          : e.action === 'rehome-to-keel'
            ? '-> keel/'
            : '-> repo/'
      lines.push(`    ${e.name}  ${annotation}`)
    }
    lines.push('')
  }
  lines.push(
    '  Fix: run `node scripts/vowen/check/agent/dirs-are-segmented.mts --fix`.',
  )
  lines.push('  Keel-canonical entries live under keel/; repo-only')
  lines.push('  entries live under repo/. Top-level dangling entries shadow')
  lines.push('  the canonical copies and break skill resolution.')
  return lines.join('\n')
}

export async function main(): Promise<void> {
  const fix = process.argv.includes('--fix')
  const entries = findDanglingEntries(REPO_ROOT)
  if (entries.length === 0) {
    return
  }
  if (!fix) {
    logger.error(formatReport(entries))
    process.exitCode = 1
    return
  }
  logger.log(`[agent/dirs-are-segmented] Applying ${entries.length} fix(es):`)
  await applyFix(entries)
  logger.log('[agent/dirs-are-segmented] Done.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that .claude/{agents,commands,hooks,skills}/ entries are segmented into keel/ and repo/',
  help: `Usage: node scripts/vowen/check/agent/dirs-are-segmented.mts [--fix]

  --fix  move each dangling entry into keel/ or repo/ and remove duplicates`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
