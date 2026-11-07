#!/usr/bin/env node
/*
 * @file Assert no tracked symlink is self-referential or points at an absolute
 *   path inside this repo. A symlink committed as `node_modules → /Users/.../
 *   <repo>/node_modules`, a self-loop, bricks every fresh clone: `pnpm install`
 *   aborts with `ELOOP: too many symbolic links`, and git keeps the symlink
 *   tracked despite `.gitignore`, ignore only applies to UNtracked paths. Root
 *   incident: a cascade swept a stray `node_modules` self-symlink into the tree
 *   via a broad `git add`; it shipped keel-wide and broke installs until
 *   untracked. The edit-time `no-self-referential-symlink-guard` blocks the
 *   `git add`; this check is the commit-time / `check --all` backstop that
 *   catches one already committed, regardless of how it got staged. Flagged:
 *
 *   - a tracked symlink (git mode 120000) whose target resolves to its own path
 *     (`a/b → /abs/a/b`) or to an ancestor that contains it (`a/b/link → ..`,
 *     which loops the same way one level up), OR
 *   - a tracked symlink whose target is an ABSOLUTE path inside this repo
 *     (machine-specific + loop-prone — a symlink into the repo should be
 *     relative), OR
 *   - any tracked `node_modules` (it is gitignored; tracking it at all is the
 *     bug, symlink or not). `--fix` untracks each offender (`git rm --cached`,
 *     via _shared/untrack-offenders.mts) and RE-RUNS the detection — the
 *     re-check, not the executor, decides the exit. Exit: 0 clean / 1 a bad
 *     symlink is tracked (or residual after `--fix`). Detection is shared with
 *     the guard via lib/self-referential-symlink.mts.
 */

import { runMain } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { getScriptLogger } from '../process/script-output.mts'
import { gitSync } from '../git/exec.mts'

import { REPO_ROOT } from '../paths.mts'
import { classifyTrackedSymlink } from '../lib/self-referential-symlink.mts'
import {
  executeUntrackActions,
  formatUntrackAction,
  planUntrackActions,
} from '../checks/untrack-offenders.mts'
import type { BadSymlink } from '../lib/self-referential-symlink.mts'
import type { UntrackAction } from '../checks/untrack-offenders.mts'

const logger = getScriptLogger()

// `git ls-files --stage` emits `<mode> <oid> <stage>\t<path>`. Mode 120000 is a
// symlink; its blob content is the link target. Read the tree (HEAD/index) so
// the check works even when the working copy has replaced the symlink with a
// real dir, exactly the post-untrack state.
export function trackedSymlinks(
  repoRoot: string,
): Array<{ p: string; oid: string }> {
  const r = gitSync(['ls-files', '--stage'], {
    cwd: repoRoot,
  })
  if (r.status !== 0) {
    return []
  }
  const out: Array<{ p: string; oid: string }> = []
  const lines = String(r.stdout ?? '').split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!line.startsWith('120000 ')) {
      continue
    }
    const tab = line.indexOf('\t')
    if (tab === -1) {
      continue
    }
    const oid = line.slice('120000 '.length, line.indexOf(' ', 7))
    out.push({ p: line.slice(tab + 1), oid })
  }
  return out
}

// Read a symlink blob's target text from the object store, not the worktree.
export function readLinkTarget(repoRoot: string, oid: string): string {
  const r = gitSync(['cat-file', '-p', oid], {
    cwd: repoRoot,
  })
  return r.status === 0 ? String(r.stdout ?? '').trim() : ''
}

/**
 * The `--fix` plan for bad tracked symlinks: `git rm --cached` per offender —
 * the working-copy entry stays, and .gitignore keeps it untracked afterward.
 * Pure — offender paths in, actions out — so the plan unit-tests without git.
 */
export function planFix(offenderPaths: readonly string[]): UntrackAction[] {
  return planUntrackActions(offenderPaths, 'rm-cached')
}

// Run the detection over the current index state.
export function detectOffenders(repoRoot: string): BadSymlink[] {
  const bad: BadSymlink[] = []
  const links = trackedSymlinks(repoRoot)
  for (let i = 0, { length } = links; i < length; i += 1) {
    const { oid, p } = links[i]!
    const target = readLinkTarget(repoRoot, oid)
    const verdict = classifyTrackedSymlink(p, target, repoRoot)
    if (verdict) {
      bad.push(verdict)
    }
  }
  return bad
}

export function main(): void {
  const repoRoot = REPO_ROOT
  const fix = process.argv.includes('--fix')
  let bad = detectOffenders(repoRoot)
  if (bad.length && fix) {
    const offenderPaths: string[] = []
    for (let i = 0, { length } = bad; i < length; i += 1) {
      offenderPaths.push(bad[i]!.linkPath)
    }
    const failures = executeUntrackActions(planFix(offenderPaths), repoRoot)
    for (let i = 0, { length } = failures; i < length; i += 1) {
      const f = failures[i]!
      logger.warn(
        `[tracked-symlinks-are-safe] fix step failed: ${formatUntrackAction(f.action)} — ${f.detail}`,
      )
    }
    // Success is measured by the RE-CHECK, never by executor belief.
    bad = detectOffenders(repoRoot)
  }
  if (bad.length) {
    logger.fail(
      `[tracked-symlinks-are-safe] tracked symlink(s) are self-referential / repo-internal-absolute${fix ? ' after --fix' : ''}:`,
    )
    for (let i = 0, { length } = bad; i < length; i += 1) {
      const b = bad[i]!
      logger.fail(`  ${b.linkPath} → ${b.target}  (${b.reason})`)
    }
    logger.error(
      '  Fix: re-run with `--fix` — each offender is untracked (the real path ' +
        'stays; .gitignore then keeps it untracked) and the detection re-runs. ' +
        'A symlink that must stay should be RELATIVE, never an absolute path ' +
        'inside the repo.',
    )
    process.exitCode = 1
    return
  }
  debugNs(
    'keel:check',
    '[tracked-symlinks-are-safe] no self-referential / repo-internal-absolute tracked symlinks.',
  )
}

// Anchor on the script location, not cwd (no-process-cwd-in-scripts-hooks).

const SCRIPT_META: ScriptMeta = {
  describe: 'checks tracked symlinks for unsafe targets',
  help: 'Usage: node scripts/vowen/check/tracked-symlinks-are-safe.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
