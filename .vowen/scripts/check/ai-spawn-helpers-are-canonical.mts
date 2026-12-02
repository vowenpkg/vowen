#!/usr/bin/env node
/**
 * @file Code-is-Law gate: ban duplicate `buildArgs` / `spawnAiAgent` forks
 *   that drift from the canonical `.vowen/scripts/ai/spawn.mts` implementation.
 *   Duplicate spawn wrappers silently rot as CLI flags evolve (for example,
 *   codex top-level `--sandbox` / `--ask-for-approval` before `exec`, or
 *   opencode `run --model`). Callers must import or re-export from
 *   `.vowen/scripts/ai/spawn.mts` instead of hand-rolling local forks.
 *   Usage: node .vowen/scripts/check/ai-spawn-helpers-are-canonical.mts [--quiet]
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { debugNs } from './debug.mts'
import { globSync } from './shared/utils.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const CANONICAL_SPAWN_PATH = '.vowen/scripts/ai/spawn.mts'

export const SPAWN_FORK_SCAN_GLOBS = [
  '.vowen/scripts/**/*.mts',
  'scripts/**/*.mts',
  'packages/ai/catalog/**/*.mts',
  '.claude/skills/**/*.mts',
  '.claude/hooks/**/*.mts',
] as const

const IGNORE_GLOBS = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/*.test.mts',
  '**/test/**',
  CANONICAL_SPAWN_PATH,
  '.vowen/scripts/check/ai-spawn-helpers-are-canonical.mts',
] as const

export interface SpawnForkViolation {
  readonly detail: string
  readonly file: string
  readonly line: number
}

// Matches a local function/arrow declaration defining `buildArgs` or
// `spawnAiAgent` (not an import or re-export `export { buildArgs } from ...`).
const DUPLICATE_DECL_RE =
  /^\s*(?:export\s+)?(?:(?:async\s+)?function\s+(?<fnName>buildArgs|spawnAiAgent)\b|(?:const|let|var)\s+(?<varName>buildArgs|spawnAiAgent)\s*=)/gm

// Matches a hand-rolled `build*AiArgs` / `spawn*AiAgent` helper in a file that
// never imports from `ai/spawn.{mts,mjs}` and constructs raw `--permission-mode`
// / `--allowedTools` CLI flags or spawns `claude` directly.
const HAND_ROLLED_WRAPPER_RE =
  /^\s*(?:export\s+)?(?:async\s+)?function\s+(?<name>(?:build\w*AiArgs|spawn\w*AiAgent))\b/gm
const IMPORTS_CANONICAL_SPAWN_RE = /from\s+['"][^'"]*ai\/spawn\.m[jt]s['"]/
const RAW_CLAUDE_CLI_RE = /['"]--permission-mode['"]|spawn\(\s*['"]claude['"]/

function lineOf(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1
    }
  }
  return line
}

export function scanSourceForSpawnForks(
  relFile: string,
  text: string,
): SpawnForkViolation[] {
  const violations: SpawnForkViolation[] = []
  DUPLICATE_DECL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = DUPLICATE_DECL_RE.exec(text))) {
    const name = match.groups?.['fnName'] ?? match.groups?.['varName'] ?? 'spawn'
    violations.push({
      detail: `declares a duplicate \`${name}\` fork instead of importing/re-exporting from \`${CANONICAL_SPAWN_PATH}\``,
      file: relFile,
      line: lineOf(text, match.index),
    })
  }
  if (!IMPORTS_CANONICAL_SPAWN_RE.test(text) && RAW_CLAUDE_CLI_RE.test(text)) {
    HAND_ROLLED_WRAPPER_RE.lastIndex = 0
    while ((match = HAND_ROLLED_WRAPPER_RE.exec(text))) {
      const name = match.groups?.['name'] ?? 'spawnAiAgent'
      violations.push({
        detail: `hand-rolls \`${name}\` with raw CLI flags instead of delegating to \`${CANONICAL_SPAWN_PATH}\``,
        file: relFile,
        line: lineOf(text, match.index),
      })
    }
  }
  return violations
}

export function scanFileForSpawnForks(
  repoRoot: string,
  relFile: string,
): SpawnForkViolation[] {
  const abs = path.join(repoRoot, relFile)
  if (!existsSync(abs)) {
    return []
  }
  return scanSourceForSpawnForks(relFile, readFileSync(abs, 'utf8'))
}

export function scanRepoForSpawnForks(
  repoRoot: string = REPO_ROOT,
): SpawnForkViolation[] {
  const files = globSync([...SPAWN_FORK_SCAN_GLOBS], {
    cwd: repoRoot,
    ignore: [...IGNORE_GLOBS],
  })
  const out: SpawnForkViolation[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    out.push(...scanFileForSpawnForks(repoRoot, files[i]!))
  }
  return out
}

export function main(repoRoot: string = REPO_ROOT): void {
  const quiet = process.argv.includes('--quiet')
  const violations = scanRepoForSpawnForks(repoRoot)
  if (violations.length > 0) {
    logger.error(
      `Duplicate AI spawn helper forks outside ${CANONICAL_SPAWN_PATH} (${violations.length}):`,
    )
    for (let i = 0, { length } = violations; i < length; i += 1) {
      const v = violations[i]!
      logger.error(`  ${v.file}:${v.line} — ${v.detail}`)
    }
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      `No duplicate buildArgs/spawnAiAgent forks found outside ${CANONICAL_SPAWN_PATH}.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'bans duplicate buildArgs/spawnAiAgent forks that drift from .vowen/scripts/ai/spawn.mts',
  help: `Usage: node .vowen/scripts/check/ai-spawn-helpers-are-canonical.mts [--quiet]`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
