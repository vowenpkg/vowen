#!/usr/bin/env node
/**
 * @file Enforce zero accidental 0-byte empty source/doc/config files across
 *   `src/`, `scripts/`, `packages/check/`, and `agents/`.
 */

import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

import { GIT_EMPTY_BLOB_OID } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  toPosix,
} from './shared.mts'

export interface EmptyFileViolation {
  file: string
  rule: 'empty-source-file'
  message: string
}

export interface EmptyFilesSummary {
  ok: boolean
  scannedFiles: number
  violations: EmptyFileViolation[]
}

export function checkEmptyFiles(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = [
    'src',
    'scripts',
    'packages/check',
    'agents',
  ],
): EmptyFilesSummary {
  const files: string[] = []
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      rel => /\.(?:mts|mjs|ts|js|json|md)$/u.test(rel),
      files,
      true,
    )
  }
  const unique = [...new Set(files.map(toPosix))].toSorted()
  const index = getActiveRepoFileIndex(rootDir)
  const blobOids = index?.gitSnapshot?.blobOids
  const dirtyFiles = index?.dirtyFiles
  const violations: EmptyFileViolation[] = []
  for (const relFile of unique) {
    if (blobOids && dirtyFiles && !dirtyFiles.has(relFile)) {
      const oid = blobOids.get(relFile)
      if (oid && oid !== GIT_EMPTY_BLOB_OID) {
        continue
      }
    }
    const cached = index?.textCache.get(relFile)
    const isEmpty =
      cached !== undefined
        ? cached.length === 0
        : statSync(path.resolve(rootDir, relFile)).size === 0
    if (isEmpty) {
      violations.push({
        file: relFile,
        rule: 'empty-source-file',
        message: `File "${relFile}" is empty (0 bytes); delete unused stubs or populate it.`,
      })
    }
  }
  return {
    ok: violations.length === 0,
    scannedFiles: unique.length,
    violations,
  }
}

export function runCheckEmptyFilesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkEmptyFiles(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Empty files check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Scan src/, scripts/, packages/check/, and agents/ for accidental 0-byte empty files',
  help: 'Usage: node check-empty-files.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckEmptyFilesCli, meta)
}
