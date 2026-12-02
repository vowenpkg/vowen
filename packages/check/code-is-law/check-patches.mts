#!/usr/bin/env node
/**
 * @file Enforce patch-file hygiene across `patches/` and
 *   `template/base/universal/patches/`:
 *   - Every `.patch` file must be a non-empty valid unified diff (`--- `,
 *     `+++ `, and `@@ ` hunk header).
 *   - Must not leak personal home paths (`/Users/<real>/` or `/home/<real>/`).
 *   - Must not contain Git merge conflict markers.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface PatchViolation {
  file: string
  rule:
    | 'patch-empty-or-invalid'
    | 'patch-personal-path'
    | 'patch-conflict-marker'
  message: string
}

export interface PatchesSummary {
  ok: boolean
  checkedPatches: number
  violations: PatchViolation[]
}

const PERSONAL_PATH_RE = /\/(?:Users|home)\/([a-zA-Z0-9._-]+)\//gu
const ALLOWED_USERS = new Set([
  'user',
  'username',
  'runner',
  'vscode',
  'codespace',
  'jdoe',
])
const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/mu

export function checkPatchContent(
  relPath: string,
  text: string,
): PatchViolation[] {
  const violations: PatchViolation[] = []
  const hasDiffHeaders =
    text.includes('--- ') && text.includes('+++ ') && text.includes('@@ ')
  if (!text.trim() || !hasDiffHeaders) {
    violations.push({
      file: relPath,
      rule: 'patch-empty-or-invalid',
      message: `Patch "${relPath}" is empty or missing unified diff headers (--- / +++ / @@).`,
    })
  }
  if (
    (text.includes('<<<<<<< ') || text.includes('>>>>>>> ')) &&
    CONFLICT_RE.test(text)
  ) {
    violations.push({
      file: relPath,
      rule: 'patch-conflict-marker',
      message: `Patch "${relPath}" contains unresolved Git merge conflict markers.`,
    })
  }
  if (text.includes('/Users/') || text.includes('/home/')) {
    PERSONAL_PATH_RE.lastIndex = 0
    let match = PERSONAL_PATH_RE.exec(text)
    while (match !== null) {
      const user = (match[1] ?? '').toLowerCase()
      if (!ALLOWED_USERS.has(user)) {
        violations.push({
          file: relPath,
          rule: 'patch-personal-path',
          message: `Patch "${relPath}" leaks personal home path "${match[0]}".`,
        })
        break
      }
      match = PERSONAL_PATH_RE.exec(text)
    }
  }
  return violations
}

export function checkPatches(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = ['patches', 'template/base/universal/patches'],
): PatchesSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!index && !existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      rel => rel.endsWith('.patch'),
      files,
      true,
    )
  }
  const unique = [...new Set(index ? files : files.map(toPosix))].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'patches')
  const violations: PatchViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = checkPatchContent(relFile, readTextCached(rootDir, relFile))
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    checkedPatches: unique.length,
    violations,
  }
}

export function runCheckPatchesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPatches(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Patches check passed (${summary.checkedPatches} patch file(s) verified).`,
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
    'Validate patches/ unified diff integrity, absence of personal home paths, and absence of conflict markers',
  help: 'Usage: node check-patches.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPatchesCli, meta)
}
