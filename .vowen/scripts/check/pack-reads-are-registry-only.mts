#!/usr/bin/env node
/**
 * @file Vowen check - nothing reads the vowen pack out of a GitHub Release. The
 *   pack publishes to GHCR, so a `gh release download` in pack code reaches a
 *   channel that carries no pack and returns nothing. WHY THIS EXISTS AS A
 *   GATE. Moving the pack to GHCR left six readers behind on the old channel,
 *   and none of them failed loudly: a fetch that finds no asset looks like an
 *   empty result, so the vowen-pack resolver lost its verified revision, a
 *   check passed vacuously, and the operator fetch broke, all while reporting
 *   success. Finding them took a hand sweep that undercounted twice, first at
 *   three then at five. A grep is not a gate, so this is the gate. THE RULE: a
 *   file that mentions the pack or its manifest must not invoke `gh release
 *   download`. Scoped to that one verb on purpose. Creating, uploading,
 *   editing, and deleting a release are different acts, and pruning the dead
 *   release series legitimately lists and deletes them. Every one of the six
 *   readers used `download`, so the narrow rule catches the whole class without
 *   an allowlist to maintain. The fix for a violation is never to re-point the
 *   download. It is to delegate to the dep-0 seed via
 *   `_shared/pack-fetcher.mts`, which owns how a pack is reached. Two
 *   implementations of the fetch is what let the readers drift in the first
 *   place. Usage: node .vowen/scripts/check/pack-reads-are-registry-only.mts
 *   [--json] [--quiet].
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { getDefaultLogger } from './shared/utils.mts'
import { normalizePath } from './shared/paths.mts'

import { REPO_ROOT } from '../paths.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

/**
 * Tokens that mark a file as pack code. A file that names neither is talking
 * about some other release series and is none of this check's business.
 */
const PACK_TOKENS: readonly string[] = ['vowen-pack', 'publish-bundle-manifest']

/**
 * The retired read. Matched as the `release` and `download` argv pair rather
 * than as one string, because these are spawn argument arrays, not a shell
 * line.
 */
const RELEASE_ARG = "'release',"
const DOWNLOAD_ARG = "'download',"

export interface PackReadFinding {
  readonly file: string
  readonly line: number
}

/**
 * Whether a file's text is pack code.
 */
export function mentionsPack(text: string): boolean {
  for (let i = 0, { length } = PACK_TOKENS; i < length; i += 1) {
    if (text.includes(PACK_TOKENS[i]!)) {
      return true
    }
  }
  return false
}

/**
 * Lines invoking the retired read.
 *
 * A comment line is skipped: this check's own prose, and the comments
 * explaining why callers delegate, both have to name the thing they forbid.
 */
export function findReleaseDownloads(text: string): number[] {
  if (!text.includes(DOWNLOAD_ARG) || !text.includes(RELEASE_ARG)) {
    return []
  }
  const lines = text.split(/\r?\n/)
  const hits: number[] = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const trimmed = lines[i]!.trimStart()
    if (trimmed.startsWith('*') || trimmed.startsWith('//')) {
      continue
    }
    if (trimmed.startsWith(DOWNLOAD_ARG)) {
      // The verb sits on its own argv line, so look back for the subcommand.
      for (let j = i - 1; j >= 0 && j >= i - 3; j -= 1) {
        if (lines[j]!.trimStart().startsWith(RELEASE_ARG)) {
          hits.push(i + 1)
          break
        }
      }
    }
  }
  return hits
}

export interface PackReadScan {
  readonly filesScanned: number
  readonly findings: PackReadFinding[]
}

export async function scanRepo(repoRoot: string): Promise<PackReadScan> {
  const tracked = await collectTrackedFiles(['**/*.mts', '**/*.mjs'], {
    cwd: repoRoot,
    dot: true,
  })
  const findings: PackReadFinding[] = []
  let filesScanned = 0
  for (
    let i = 0, { length } = tracked.length ? tracked : [];
    i < length;
    i += 1
  ) {
    const file = normalizePath(tracked[i]!)
    let text: string
    try {
      text = readFileSync(path.join(repoRoot, file), 'utf8')
    } catch {
      continue
    }
    if (!mentionsPack(text)) {
      continue
    }
    filesScanned += 1
    for (const line of findReleaseDownloads(text)) {
      findings.push({ file, line })
    }
  }
  return { filesScanned, findings }
}

export function formatFailure(scan: PackReadScan): string {
  return [
    `${scan.findings.length} location(s) read the vowen pack from a GitHub Release:`,
    '',
    ...scan.findings.map(finding => `  ${finding.file}:${finding.line}`),
    '',
    'Saw: a `gh release download` in code that names the pack.',
    'Wanted: the pack read from the registry it publishes to.',
    '',
    'Fix: delegate to the dep-0 seed via _shared/pack-fetcher.mts. Do NOT re-point',
    'the download: a second implementation of the fetch is what let six readers',
    'drift onto a dead channel, each returning nothing while reporting success.',
  ].join('\n')
}

export async function main(): Promise<number> {
  const scan = await scanRepo(REPO_ROOT)
  if (isJsonRequested(process.argv)) {
    logger.log(JSON.stringify(scan, undefined, 2))
    return scan.findings.length === 0 ? 0 : 1
  }
  if (scan.findings.length > 0) {
    logger.fail(formatFailure(scan))
    return 1
  }
  if (!process.argv.includes('--quiet')) {
    debugNs(
      'vowen:check',
      `No GitHub-Release pack reads across ${scan.filesScanned} pack-related file(s).`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks nothing reads the vowen pack out of a GitHub Release instead of the registry',
  help: `Usage: node .vowen/scripts/check/pack-reads-are-registry-only.mts [flags]

  --json   emit the measurement as JSON instead of prose
  --quiet  suppress the pass message

Scoped to \`gh release download\` in code that names the pack. Creating,
uploading, and deleting a release are different acts, so pruning the dead release
series is unaffected.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
