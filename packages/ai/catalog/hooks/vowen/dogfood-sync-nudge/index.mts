#!/usr/bin/env node
// Claude Code Stop hook — dogfood-sync-nudge.
//
// Fires at turn-end in vowen. The vowen dogfoods its own
// template: the root `.claude/`, `.config/`, `.vowen/scripts/`, and
// CLAUDE.md vowen block are git-tracked COPIES that the running session
// actually uses. The vowen rule (CLAUDE.md "sync work"):
//
//   Every `template/` edit triggers a same-turn dogfood sync
//   (`pnpm run dogfood:write`) — an
//   un-synced `template/` edit leaves the LIVE copy stale.
//
// This hook enforces it on real filesystem state, not turn narration: it
// lists the `template/<X>` files this session changed (vs origin/main + the
// working tree), compares each to its dogfood twin `./<X>`, and if any differ
// it reminds you to sync. CLAUDE.md is compared by its vowen block only
// (the `<vowen-canonical>` markers) — the preamble + project-specific
// postamble are repo-owned and intentionally NOT mirrored.
//
// Only runs when a `template/` directory exists at the project root (i.e. we
// are IN the vowen). In a synced vowen repo there is no template/, so
// the hook is a no-op.
//
// Non-blocking: returns a `notify` verdict (printed to stderr, exit 0) —
// informational, never blocks, Stop hooks fire after the turn.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { spawnSync } from '../shared/child-process.mts'
import type { SpawnSyncOptions } from '../shared/runtime-util.mts'

import { invalidateGitDispatchCache } from '../../../../../../.vowen/scripts/git/fs-checkout.mts'
import { gitPorcelain } from '../../../../../../.vowen/scripts/git/porcelain.mts'

import { defineHook, notify, runHook } from '../shared/guard.mts'
import type { GuardResult } from '../shared/guard.mts'
import { extractVowenBlock } from '../shared/vowen/markers.mts'
import { spawnTimeoutMs } from '../shared/spawn-timeout.mts'
import { resolveProjectPath } from '../shared/paths.mts'

export function getProjectDir(): string {
  return resolveProjectPath()
}

// Extract the vowen block (BEGIN…END) from a CLAUDE.md; undefined when the
// markers are absent. Delegates to the shared vowen-marker extractor.
export function vowenBlock(content: string): string | undefined {
  return extractVowenBlock(content)
}

// List template/* files this session touched: committed-vs-origin + dirty
// working tree. Cheap — two `git` calls, name-only.
export function changedTemplateFiles(repoDir: string): string[] {
  const out = new Set<string>()
  for (const args of [
    ['diff', '--name-only', 'origin/HEAD…HEAD'],
    ['diff', '--name-only', 'origin/main…HEAD'],
  ]) {
    const r = spawnSync('git', args, {
      cwd: repoDir,
      timeout: spawnTimeoutMs(5000),
    })
    if (r.status !== 0) {
      continue
    }
    const raws = String(r.stdout).split(/\r?\n/)
    for (let i = 0, { length } = raws; i < length; i += 1) {
      const line = raws[i]!.trim()
      if (line.startsWith('template/')) {
        out.add(line)
      }
    }
  }
  const status = gitPorcelain(repoDir)
  if (status.ok) {
    const raws = status.raw.split(/\r?\n/)
    for (let i = 0, { length } = raws; i < length; i += 1) {
      const raw = raws[i]!
      if (!raw.trim()) {
        continue
      }
      // `git status --porcelain` lines carry a 2-char status prefix.
      const file = raw.slice(3).trim()
      if (file.startsWith('template/')) {
        out.add(file)
      }
    }
  }
  return [...out]
}

// Files the dogfood copy MERGES rather than copies verbatim — comparing them
// byte-for-byte false-fires. settings.json is merge(template vowen hooks ∪
// repo-tier hook declarations), so the dogfood has extra `.claude/hooks/repo/*`
// entries the template never will. Its sync is validated by the sync's own
// settings_merge_drift check, not by this hook. (CLAUDE.md is handled below by
// vowen-block-only comparison.)
const MERGE_TARGET_BASENAMES = new Set(['settings.json'])

// A changed template file is "unsynced" when its dogfood twin differs.
// CLAUDE.md compares by vowen block only; merge-target files are skipped;
// everything else is byte-compare.
export function isUnsynced(repoDir: string, templateRel: string): boolean {
  const base = path.basename(templateRel)
  if (MERGE_TARGET_BASENAMES.has(base)) {
    return false
  }
  const twinRel = templateRel.slice('template/'.length)
  const templateAbs = path.join(repoDir, templateRel)
  const twinAbs = path.join(repoDir, twinRel)
  if (!existsSync(templateAbs) || !existsSync(twinAbs)) {
    // A new template file with no twin yet IS unsynced.
    return existsSync(templateAbs) && !existsSync(twinAbs)
  }
  let tpl: string
  let twin: string
  try {
    tpl = readFileSync(templateAbs, 'utf8')
    twin = readFileSync(twinAbs, 'utf8')
  } catch {
    return false
  }
  if (base === 'AGENTS.md') {
    const a = vowenBlock(tpl)
    const b = vowenBlock(twin)
    if (a === undefined || b === undefined) {
      return false
    }
    return a !== b
  }
  return tpl !== twin
}

// Run the dogfood sync as an immediate follow-up so the live tree can never
// drift from template/. VOWEN_SYNC=1 marks the child: its own sync commits
// carry the sync guard exceptions and — because this hook early-returns when
// VOWEN_SYNC=1 — cannot recurse back into another auto-sync.
export function autosync(repoDir: string): {
  ok: boolean
  output: string
} {
  const r = spawnSync(
    process.execPath,
    ['scripts/repo/dogfood/fix.mts'],
    // null-proto options-bag idiom: `__proto__: null` keeps the options prototype-free but changes the literal's inferred type, so the double cast is required to pass it as SpawnSyncOptions.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- proto
    {
      __proto__: null,
      cwd: repoDir,
      env: { __proto__: null, ...process.env, VOWEN_SYNC: '1' },
      timeout: 180_000,
    } as unknown as SpawnSyncOptions,
  )
  return {
    ok: r.status === 0,
    output: `${String(r.stdout ?? '')}${String(r.stderr ?? '')}`,
  }
}

export const check = (): GuardResult => {
  const repoDir = getProjectDir()
  // Only the vowen has a template/ tree to sync FROM.
  if (!existsSync(path.join(repoDir, 'template'))) {
    return undefined
  }
  // A sync child sets VOWEN_SYNC=1 — never auto-sync from within a sync.
  if (process.env['VOWEN_SYNC'] === '1') {
    return undefined
  }
  const changed = changedTemplateFiles(repoDir)
  if (changed.length === 0) {
    return undefined
  }
  const stale = changed.filter(f => isUnsynced(repoDir, f))
  if (stale.length === 0) {
    return undefined
  }
  // Auto-dogfood: propagate the template edit into the live tree right now so
  // the dogfood copy is never left stale. A clean re-check exits silently;
  // a residual drift nudges with the files and the one fix command.
  const result = autosync(repoDir)
  invalidateGitDispatchCache()
  const residual = changed.filter(f => isUnsynced(repoDir, f))
  if (result.ok && residual.length === 0) {
    return undefined
  }
  const shown = residual.slice(0, 3)
  const more =
    residual.length > shown.length
      ? ` …and ${residual.length - shown.length} more`
      : ''
  return notify(
    `dogfood-sync-nudge: auto-sync left the dogfood copy stale: ${shown.join(', ')}${more} - run \`pnpm run dogfood:write\`.\n`,
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  mode: 'vowen',
  type: 'nudge',
})
void runHook(hook, import.meta.url)
