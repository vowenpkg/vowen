#!/usr/bin/env node
/**
 * @file Enforce repository symlink safety across `src/`, `scripts/`,
 *   `packages/check/`, `.config/`, and `agents/`: block broken symlinks and
 *   symlinks resolving outside the repository root.
 */

import { existsSync, readdirSync, readlinkSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, toPosix } from './shared.mts'

export interface SymlinkViolation {
  file: string
  rule: 'symlink-broken' | 'symlink-escapes-repo'
  target: string
  message: string
}

export interface SymlinksSummary {
  ok: boolean
  checkedSymlinks: number
  violations: SymlinkViolation[]
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist'])

function inspectSymlink(
  rootDir: string,
  relFile: string,
  absPath: string,
  violations: SymlinkViolation[],
): void {
  const rawTarget = readlinkSync(absPath)
  const resolvedTarget = path.resolve(path.dirname(absPath), rawTarget)
  const relFromRoot = toPosix(path.relative(rootDir, resolvedTarget))
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    violations.push({
      file: relFile,
      rule: 'symlink-escapes-repo',
      target: rawTarget,
      message: `Symlink "${relFile}" -> "${rawTarget}" escapes repository root.`,
    })
  } else if (!existsSync(resolvedTarget)) {
    violations.push({
      file: relFile,
      rule: 'symlink-broken',
      target: rawTarget,
      message: `Broken symlink "${relFile}" -> "${rawTarget}" target does not exist.`,
    })
  }
}

function walkSymlinks(
  rootDir: string,
  absDir: string,
  violations: SymlinkViolation[],
): number {
  let count = 0
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const absPath = path.join(absDir, entry.name)
    if (entry.isSymbolicLink()) {
      count += 1
      inspectSymlink(
        rootDir,
        toPosix(path.relative(rootDir, absPath)),
        absPath,
        violations,
      )
      continue
    }
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      count += walkSymlinks(rootDir, absPath, violations)
    }
  }
  return count
}

export function checkSymlinks(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = [
    'src',
    'scripts',
    'packages/check',
    '.config',
    'agents',
  ],
): SymlinksSummary {
  const violations: SymlinkViolation[] = []
  let checkedSymlinks = 0
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    const prefixes = relRoots.map(r => `${toPosix(r).replace(/\/$/u, '')}/`)
    for (const relSym of index.symlinks) {
      if (prefixes.some(prefix => relSym.startsWith(prefix))) {
        checkedSymlinks += 1
        inspectSymlink(
          rootDir,
          relSym,
          path.resolve(rootDir, relSym),
          violations,
        )
      }
    }
    return {
      ok: violations.length === 0,
      checkedSymlinks,
      violations,
    }
  }
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!existsSync(absRoot)) {
      continue
    }
    checkedSymlinks += walkSymlinks(rootDir, absRoot, violations)
  }
  return {
    ok: violations.length === 0,
    checkedSymlinks,
    violations,
  }
}

export function runCheckSymlinksCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSymlinks(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Symlinks check passed (${summary.checkedSymlinks} symlink(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Scan repository directories for broken symlinks or symlinks escaping the repository root',
  help: 'Usage: node check-symlinks.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckSymlinksCli, meta)
}
