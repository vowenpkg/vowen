#!/usr/bin/env node
/*
 * @file Vowen measurement - what every session pays before the first prompt.
 *
 *   Three gates already watch the always-loaded surface and all three are
 *   CEILINGS: `claude-md-size-guard` (whole-file byte cap),
 *   `claude-md-section-size-guard` (lines per section) and
 *   `check/agent/md-fits-the-project-doc-budget.mts` (Codex's
 *   `project_doc_max_bytes`). A ceiling answers "may this land?". None of them
 *   answers "what does the load cost?", so the number nobody owns is the total
 *   a session pays before it reads a single instruction.
 *
 *   This measures it. The surface is the set of files the harness loads
 *   unconditionally at session start: the project doc, its aliases, and every
 *   rule file under `.claude/rules/`. Everything else a session may read - a
 *   skill body, a doc page, a source file - is loaded on demand and is not
 *   counted here.
 *
 *   Bytes are the measurement. Tokens are an ESTIMATE, bytes divided by
 *   {@link BYTES_PER_TOKEN}, and the divisor is printed beside the number so
 *   the estimate never reads as a count from a tokenizer.
 *
 *   The redundancy pass names the optimization target rather than the symptom.
 *   A CLAUDE.md bullet is supposed to say WHAT in one line and link WHERE; a
 *   bullet that restates its own linked doc is paying for the same sentence
 *   twice, in every session, in every member repo. Those are CANDIDATES for a
 *   human to judge, never automatic findings - the detector is deliberately
 *   narrow so its output stays worth reading.
 *
 *   Usage: node .vowen/scripts/context-cost.mts [--json]
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getDefaultLogger } from './logger/default.mts'
import { isMainModule } from './process/is-main-module.mts'
import { isJsonRequested, runMain } from './process/main/run.mts'
import { findRedundantBullets } from './lib/claude-md-redundancy.mts'
import { REPO_ROOT } from './paths.mts'

import type { ScriptMeta } from './process/main/run.mts'
import type { RedundancyCandidate } from './lib/claude-md-redundancy.mts'

const logger = getDefaultLogger()

/**
 * Bytes per token, for the ESTIMATE only.
 *
 * ASCII prose runs near this ratio across the common BPE vocabularies. It is a
 * divisor, not a tokenizer, and every surface that prints a token number also
 * prints this divisor so the number cannot be mistaken for a measurement.
 */
export const BYTES_PER_TOKEN = 3.7

/**
 * The project docs a harness reads unconditionally, relative to the repo root.
 *
 * `AGENTS.md` is usually a symlink to `CLAUDE.md` in a vowen repo. Both names
 * are listed because a member may carry two real files, and the alias case is
 * resolved by real path rather than assumed.
 */
export const PROJECT_DOC_NAMES: readonly string[] = ['AGENTS.md', 'CLAUDE.md']

/**
 * The rule directories a harness reads unconditionally, relative to the repo
 * root. Vowen rules sync in; repo rules are host-owned. Both load.
 */
export const RULE_DIRS: readonly string[] = [
  '.claude/rules/vowen',
  '.claude/rules/repo',
]

export type ContextSurfaceKind = 'project-doc' | 'rule'

export interface ContextSurface {
  /**
   * The already-counted surface this one resolves to, when it is a second name
   * for the same bytes. An alias costs a session nothing extra, so it is
   * reported and excluded from the total.
   */
  readonly aliasOf?: string | undefined
  readonly bytes: number
  readonly kind: ContextSurfaceKind
  readonly path: string
}

export interface ContextCostReport {
  readonly bytesPerToken: number
  readonly estimatedTokens: number
  readonly redundancyCandidates: readonly RedundancyCandidate[]
  readonly surfaces: readonly ContextSurface[]
  readonly totalBytes: number
}

/**
 * Byte size of a file, or undefined when the repo does not carry it.
 *
 * Read as bytes off disk rather than via `statSync`, so a symlink reports the
 * size of what it points at rather than the length of its own target string.
 */
export function surfaceByteSize(abs: string): number | undefined {
  if (!existsSync(abs)) {
    return undefined
  }
  return readFileSync(abs).byteLength
}

function sortedMarkdownFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter(name => name.endsWith('.md'))
    .toSorted()
}

/**
 * Every file the harness loads unconditionally at session start, ranked by
 * bytes, largest first.
 *
 * A file whose real path was already counted is kept in the ranking with its
 * `aliasOf` set, so the reader sees the second name exists without the bytes
 * being double-counted.
 */
export function collectContextSurfaces(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): ContextSurface[] {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const surfaces: ContextSurface[] = []
  const seenByRealPath = new Map<string, string>()
  const add = (rel: string, kind: ContextSurfaceKind): void => {
    const abs = path.join(repoRoot, rel)
    const bytes = surfaceByteSize(abs)
    if (bytes === undefined) {
      return
    }
    let real = abs
    try {
      real = realpathSync(abs)
    } catch {
      // An unreadable link is still a surface; treat it as its own path.
    }
    const first = seenByRealPath.get(real)
    if (first === undefined) {
      seenByRealPath.set(real, rel)
      surfaces.push({ bytes, kind, path: rel })
      return
    }
    surfaces.push({ aliasOf: first, bytes, kind, path: rel })
  }
  for (let i = 0, { length } = PROJECT_DOC_NAMES; i < length; i += 1) {
    add(PROJECT_DOC_NAMES[i]!, 'project-doc')
  }
  for (let i = 0, { length } = RULE_DIRS; i < length; i += 1) {
    const dir = RULE_DIRS[i]!
    const names = sortedMarkdownFiles(path.join(repoRoot, dir))
    for (let j = 0, count = names.length; j < count; j += 1) {
      add(`${dir}/${names[j]!}`, 'rule')
    }
  }
  return surfaces.toSorted(
    (a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path),
  )
}

/**
 * Bytes a session actually pays: every surface except the aliases, which cost
 * nothing beyond the file they name.
 */
export function totalSurfaceBytes(surfaces: readonly ContextSurface[]): number {
  let total = 0
  for (let i = 0, { length } = surfaces; i < length; i += 1) {
    const surface = surfaces[i]!
    if (surface.aliasOf === undefined) {
      total += surface.bytes
    }
  }
  return total
}

/**
 * The token ESTIMATE for a byte count. Rounded, never precise.
 */
export function estimateTokens(bytes: number): number {
  return Math.round(bytes / BYTES_PER_TOKEN)
}

/**
 * Read a repo-relative doc, or undefined when it is absent.
 */
export function docReaderFor(
  repoRoot: string,
): (rel: string) => string | undefined {
  return rel => {
    const abs = path.join(repoRoot, rel)
    return existsSync(abs) ? readFileSync(abs, 'utf8') : undefined
  }
}

/**
 * The whole measurement: ranked surfaces, the total, the token estimate and
 * the redundancy candidates.
 */
export function measureContextCost(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): ContextCostReport {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const surfaces = collectContextSurfaces({ repoRoot })
  const totalBytes = totalSurfaceBytes(surfaces)
  const claudeMdPath = path.join(repoRoot, 'AGENTS.md')
  const claudeMd = existsSync(claudeMdPath)
    ? readFileSync(claudeMdPath, 'utf8')
    : ''
  return {
    bytesPerToken: BYTES_PER_TOKEN,
    estimatedTokens: estimateTokens(totalBytes),
    redundancyCandidates: findRedundantBullets(
      claudeMd,
      docReaderFor(repoRoot),
    ),
    surfaces,
    totalBytes,
  }
}

// ---------------------------------------------------------------------------
// Output.
// ---------------------------------------------------------------------------

function padEnd(value: string, width: number): string {
  return value.length >= width
    ? value
    : value + ' '.repeat(width - value.length)
}

function padStart(value: string, width: number): string {
  return value.length >= width
    ? value
    : ' '.repeat(width - value.length) + value
}

/**
 * The human table: one row per surface, largest first, then the total and the
 * token estimate with its divisor named.
 */
export function renderContextCost(report: ContextCostReport): string {
  const { surfaces } = report
  let widest = 4
  for (let i = 0, { length } = surfaces; i < length; i += 1) {
    const width = surfaces[i]!.path.length
    if (width > widest) {
      widest = width
    }
  }
  const lines: string[] = [
    `${padEnd('surface', widest)}  ${padStart('bytes', 8)}  ${padStart('~tokens', 8)}  kind`,
  ]
  for (let i = 0, { length } = surfaces; i < length; i += 1) {
    const surface = surfaces[i]!
    const note =
      surface.aliasOf === undefined
        ? surface.kind
        : `${surface.kind} (alias of ${surface.aliasOf}, not counted)`
    lines.push(
      `${padEnd(surface.path, widest)}  ${padStart(String(surface.bytes), 8)}  ` +
        `${padStart(String(estimateTokens(surface.bytes)), 8)}  ${note}`,
    )
  }
  lines.push('')
  lines.push(
    `total ${report.totalBytes} bytes across ${surfaces.filter(surface => surface.aliasOf === undefined).length} files, ` +
      `about ${report.estimatedTokens} tokens (estimate: bytes / ${report.bytesPerToken}).`,
  )
  const { redundancyCandidates } = report
  lines.push('')
  if (redundancyCandidates.length === 0) {
    lines.push('no bullet restates the doc it links.')
    return lines.join('\n')
  }
  lines.push(
    `${redundancyCandidates.length} bullet(s) restate the doc they link. ` +
      'These are CANDIDATES for a human to judge, not findings:',
  )
  for (let i = 0, { length } = redundancyCandidates; i < length; i += 1) {
    const candidate = redundancyCandidates[i]!
    lines.push(
      `  AGENTS.md:${candidate.line}  ${candidate.bulletBytes} bytes  ` +
        `${candidate.signal}  ${candidate.doc}`,
    )
  }
  return lines.join('\n')
}

export async function main(): Promise<number> {
  const report = measureContextCost()
  if (isJsonRequested(process.argv)) {
    logger.log(JSON.stringify(report, undefined, 2))
    return 0
  }
  logger.log(renderContextCost(report))
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'measures the bytes every session loads before the first prompt, ranked',
  help: `Usage: node .vowen/scripts/context-cost.mts [--json]

  --json  print the report as a machine-readable object

Ranks every always-loaded surface - AGENTS.md, its aliases, and every rule
file under .claude/rules/ - by bytes, largest first, and prints the total
with a token ESTIMATE (bytes / ${BYTES_PER_TOKEN}, the divisor is printed beside it).

It also lists AGENTS.md bullets whose own text restates the topic doc they
link. A bullet is meant to say what in one line and point to where, so a
restating bullet pays for the same sentence in every session of every member
repo. The list is candidates for a human to judge, never automatic findings.

The three existing gates are ceilings, not measurements: claude-md-size-guard,
claude-md-section-size-guard, and check/agent/md-fits-the-project-doc-budget.`,
  json: 'native',
  intents: [
    'measure session context token cost',
    'check agents md byte budget',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
