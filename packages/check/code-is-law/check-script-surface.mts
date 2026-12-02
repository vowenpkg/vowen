#!/usr/bin/env node
/**
 * @file Enforce script-surface hygiene under code-is-law: no raw shell scripts
 *   under scripts/, CLI modules must guard runMain() with isMainModule(), and
 *   individual CLI scripts must stay focused with bounded flag counts.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  getGitTrackedFileSet,
  readFlagValue,
  readTextCached,
} from './shared.mts'

export const DEFAULT_MAX_CLI_FLAGS = 12

export interface ScriptSurfaceViolation {
  file: string
  rule:
    | 'shell-script-in-scripts'
    | 'unguarded-run-main'
    | 'cli-missing-describe-meta'
    | 'flag-heavy-cli'
  message: string
}

export interface ScriptSurfaceSummary {
  ok: boolean
  scannedScripts: number
  violations: ScriptSurfaceViolation[]
}

const SHELL_EXT_RE = /\.(?:sh|bash|zsh)$/u
const CLI_FLAG_LITERAL_RE = /['"`](--[a-z][a-z0-9-]*)['"`]/gu

export function countDistinctCliFlags(source: string): string[] {
  const flags = new Set<string>()
  for (const match of source.matchAll(CLI_FLAG_LITERAL_RE)) {
    const flag = match[1]!
    if (flag !== '--help' && flag !== '--describe' && flag !== '--json') {
      flags.add(flag)
    }
  }
  return [...flags].toSorted()
}

export function checkScriptSource(
  relPath: string,
  source: string,
  maxFlags = DEFAULT_MAX_CLI_FLAGS,
): ScriptSurfaceViolation[] {
  const violations: ScriptSurfaceViolation[] = []
  const hasRunMain = /\brunMain\s*\(/u.test(source)
  if (hasRunMain && !/\bisMainModule\s*\(/u.test(source)) {
    violations.push({
      file: relPath,
      rule: 'unguarded-run-main',
      message:
        'Script calls runMain() without an isMainModule() guard; importing it in tests will execute the CLI.',
    })
  }
  if (hasRunMain && !/\bdescribe\s*:/u.test(source)) {
    violations.push({
      file: relPath,
      rule: 'cli-missing-describe-meta',
      message:
        'Script calls runMain() without a ScriptMeta.describe field; every CLI must self-describe via --describe.',
    })
  }
  const flags = countDistinctCliFlags(source)
  if (flags.length > maxFlags) {
    violations.push({
      file: relPath,
      rule: 'flag-heavy-cli',
      message: `Script declares ${flags.length} distinct CLI flags (limit ${maxFlags}); split into focused .mts scripts.`,
    })
  }
  return violations
}

export function checkScriptSurface(
  rootDir = REPO_ROOT,
  options: {
    roots?: readonly string[]
    maxFlags?: number
  } = {},
): ScriptSurfaceSummary {
  const roots = options.roots ?? ['scripts']
  const maxFlags = options.maxFlags ?? DEFAULT_MAX_CLI_FLAGS
  const violations: ScriptSurfaceViolation[] = []
  const mtsFiles: string[] = []
  const shellFiles: string[] = []

  for (const relRoot of roots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!existsSync(absRoot)) {
      continue
    }
    collectFiles(
      rootDir,
      absRoot,
      name => name.endsWith('.mts') && !name.endsWith('.test.mts'),
      mtsFiles,
    )
    collectFiles(rootDir, absRoot, name => SHELL_EXT_RE.test(name), shellFiles)
  }

  for (const relShell of shellFiles.toSorted()) {
    violations.push({
      file: relShell,
      rule: 'shell-script-in-scripts',
      message:
        'Shell script committed under scripts/; replace with a typed .mts script.',
    })
  }

  const index = getActiveRepoFileIndex(rootDir)
  const useDefaultCap = maxFlags === DEFAULT_MAX_CLI_FLAGS
  const cleanScope =
    useDefaultCap && index && getGitTrackedFileSet(rootDir)
      ? openCleanBlobScope(rootDir, index, 'script-surface:12')
      : undefined
  for (const relMts of mtsFiles.toSorted()) {
    if (cleanScope?.isClean(relMts)) {
      continue
    }
    const source = readTextCached(rootDir, relMts)
    const hits = checkScriptSource(relMts, source, maxFlags)
    if (hits.length === 0) {
      cleanScope?.markClean(relMts)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()

  return {
    ok: violations.length === 0,
    scannedScripts: mtsFiles.length + shellFiles.length,
    violations,
  }
}

export function runCheckScriptSurfaceCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const maxFlagsRaw = readFlagValue(args, '--max-flags')
  const maxFlags = maxFlagsRaw
    ? Number.parseInt(maxFlagsRaw, 10)
    : DEFAULT_MAX_CLI_FLAGS
  const summary = checkScriptSurface(rootDir, { maxFlags })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Script surface check passed (${summary.scannedScripts} script(s) scanned).`,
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
    'Enforce focused .mts CLI scripts: no shell scripts under scripts/, guarded runMain(), and bounded flag counts',
  help: 'Usage: node check-script-surface.mts [--max-flags 12] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckScriptSurfaceCli, meta)
}
