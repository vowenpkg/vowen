#!/usr/bin/env node
import { sharedTemplateBaseAgentsMdPath } from './paths/util.mts'
/**
 * @file Trim the CLAUDE.md vowen-canonical block under its byte cap by dropping
 *   the last `; `-clause of the fattest doc-linked bullet (its detail lives in
 *   the linked docs/vowen/agents.md page). Report-only by default; `--apply`
 *   writes.
 *   Operates on the live CLAUDE.md and, in the vowen, the template source.
 *   Deterministic. Backs the `claude-md-section-size-guard` remediation and the
 *   `pnpm run fix` auto-trim. Usage: node .vowen/scripts/trim-claude-md.mts #
 *   report what it would trim node .vowen/scripts/trim-claude-md.mts --apply #
 *   trim in place.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from './process/script-output.mts'

import { REPO_ROOT } from './paths.mts'
import {
  applyClaudeMdTrim,
  vowenBlockBytes,
  vowenBlockCapFor,
  trimVowenBlockToFit,
} from './lib/claude-md-trim.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

/**
 * The CLAUDE.md files this repo owns: the live root file and, in the
 * vowen, the sync-source template copy.
 */
export function claudeMdFiles(repoRoot: string): string[] {
  return [
    path.join(repoRoot, 'AGENTS.md'),
    sharedTemplateBaseAgentsMdPath(repoRoot),
  ]
}

export function reportFile(file: string): boolean {
  if (!existsSync(file)) {
    return false
  }
  const content = readFileSync(file, 'utf8')
  const bytes = vowenBlockBytes(content)
  if (bytes === undefined) {
    return false
  }
  const rel = path.relative(REPO_ROOT, file)
  const cap = vowenBlockCapFor(content)
  if (bytes <= cap) {
    logger.log(`${rel}: vowen block ${bytes}/${cap} bytes (ok).`)
    return false
  }
  const { trims } = trimVowenBlockToFit(content, cap)
  logger.warn(
    `${rel}: vowen block ${bytes}/${cap} bytes — over by ${bytes - cap}; ` +
      `${trims.length} clause-trim(s) would fit it. Run ` +
      `\`node .vowen/scripts/trim-claude-md.mts --apply\`.`,
  )
  return true
}

export function main(): void {
  const files = claudeMdFiles(REPO_ROOT)
  if (process.argv.includes('--apply')) {
    const results = applyClaudeMdTrim(files)
    if (results.length === 0) {
      logger.log('trim-claude-md: nothing to trim (every block under cap).')
      return
    }
    for (let i = 0, { length } = results; i < length; i += 1) {
      const r = results[i]!
      const rel = path.relative(REPO_ROOT, r.file)
      if (r.normalized) {
        logger.info(
          `${rel}: normalized (non-lossy — trailing whitespace / blank-line runs)`,
        )
      }
      for (let j = 0, jl = r.trims.length; j < jl; j += 1) {
        logger.info(
          `${rel} L${r.trims[j]!.line + 1}: trimmed last clause of the fattest bullet`,
        )
      }
    }
    return
  }
  let anyOver = false
  for (let i = 0, { length } = files; i < length; i += 1) {
    if (reportFile(files[i]!)) {
      anyOver = true
    }
  }
  if (anyOver) {
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'trims the CLAUDE.md vowen-canonical block under its byte cap by dropping bullet clauses',
  help: `Usage: node .vowen/scripts/trim-claude-md.mts [flags]

  (no flags)  report what it would trim; exit 1 when a block is over cap
  --apply     trim in place`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
