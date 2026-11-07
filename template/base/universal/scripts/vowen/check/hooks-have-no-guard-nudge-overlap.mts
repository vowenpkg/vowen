import { getScriptLogger } from '../process/script-output.mts'
import { sharedScriptsKeelCheckPath } from '../paths/util.mts'
// Keel check — nudge/guard duplication.
//
// Keel convention (CLAUDE.md hook naming): a `-guard` hook BLOCKS, a
// `-nudge` hook NUDGES. One surface per concern — never both a `-guard`
// and a `-nudge` for the same thing. Duplication has crept in before (a
// prose-antipattern nudge overlapping its guard) and was resolved by dropping
// the nudge in favor of the hard guard. This check stops it from recurring.
//
// ERROR: `<base>-guard` + `<base>-nudge` on the SAME event — collapse to one,
// prefer the guard. Different events are complementary, not duplicate.
//
// ADVISORY: two hooks share a leading name segment but differ after it (e.g.
// `ai-config-poisoning-guard` + `ai-config-drift-nudge`). These MAY
// be distinct facets or a latent duplicate — the check cannot tell semantic
// overlap from a shared prefix, so it lists them for a human glance without
// failing.
//
// Usage: node scripts/vowen/check/hooks-have-no-guard-nudge-overlap.mts [--quiet]

import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { sharedClaudeHooksKeelPath } from '../paths/util.mts'

const logger = getScriptLogger()

export interface OverlapReport {
  exactCollisions: string[]
  prefixPairs: Array<{ guard: string; nudge: string; prefix: string }>
}

/**
 * List the immediate `<name>` hook directories under a keel hooks dir. Returns
 * an empty array when the dir is absent, a repo with no hooks.
 */
export function listHookNames(hooksDir: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(hooksDir)
  } catch {
    return []
  }
  const names: string[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const name = entries[i]!
    // Skip shared utilities + dotfiles; only real hook dirs.
    if (name === '_shared' || name.startsWith('.')) {
      continue
    }
    try {
      if (statSync(path.join(hooksDir, name)).isDirectory()) {
        names.push(name)
      }
    } catch {}
  }
  return names
}

/**
 * Count the leading `-`-delimited segments two names share.
 * `['claude','md','size']` vs `['claude','md','prefer',…]` → 2.
 */
export function sharedPrefixSegments(
  a: readonly string[],
  b: readonly string[],
): number {
  const max = Math.min(a.length, b.length)
  let i = 0
  while (i < max && a[i] === b[i]) {
    i += 1
  }
  return i
}

/**
 * Classify hook names into nudge/guard overlap reports.
 *
 * - Exact collision: `<base>-guard` AND `<base>-nudge` both present.
 * - Prefix pair: a `*-guard` and a `*-nudge` share their first `-` segment but
 *   are not an exact-base collision, advisory only.
 */
export function findOverlap(names: readonly string[]): OverlapReport {
  const guards = new Set<string>()
  const nudges = new Set<string>()
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (name.endsWith('-guard')) {
      guards.add(name.slice(0, -'-guard'.length))
    } else if (name.endsWith('-nudge')) {
      nudges.add(name.slice(0, -'-nudge'.length))
    }
  }
  const exactCollisions: string[] = []
  for (const base of guards) {
    if (nudges.has(base)) {
      exactCollisions.push(base)
    }
  }
  exactCollisions.sort()

  const collisionSet = new Set(exactCollisions)
  const prefixPairs: OverlapReport['prefixPairs'] = []
  for (const guardBase of guards) {
    const guardSegs = guardBase.split('-')
    for (const nudgeBase of nudges) {
      // Skip the exact-collision case, reported above.
      if (
        guardBase === nudgeBase ||
        collisionSet.has(guardBase) ||
        collisionSet.has(nudgeBase)
      ) {
        continue
      }
      // Require a 2+-segment shared leading prefix. A single shared segment
      // (`path-*`, `commit-*`, `claude-*`) is too coarse — those are distinct
      // concerns that merely share a namespace. Two segments
      // (`claude-md-*`, `parallel-agent-*`) is a strong enough signal that the
      // pair might be the same concern, worth a human glance.
      const nudgeSegs = nudgeBase.split('-')
      const shared = sharedPrefixSegments(guardSegs, nudgeSegs)
      if (shared >= 2) {
        prefixPairs.push({
          guard: `${guardBase}-guard`,
          nudge: `${nudgeBase}-nudge`,
          prefix: guardSegs.slice(0, shared).join('-'),
        })
      }
    }
  }
  prefixPairs.sort((a, b) => a.guard.localeCompare(b.guard))
  return { exactCollisions, prefixPairs }
}

/**
 * Check-script base names. Unlike a hook, a check is a flat `.mts` file rather
 * than a directory holding `index.mts`.
 */
export function listCheckNames(checkDir: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(checkDir)
  } catch {
    return []
  }
  const names: string[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (entry.endsWith('.mts') && !entry.startsWith('.')) {
      names.push(entry.slice(0, -'.mts'.length))
    }
  }
  return names.toSorted()
}

/**
 * Words that carry no concern: assertion scaffolding every check name shares.
 */
export const NAME_STOP_WORDS: readonly string[] = ['are', 'have', 'not', 'the']

/**
 * The concern-bearing tokens of an enforcer name.
 */
export function nameTokens(name: string): string[] {
  return name
    .split('-')
    .filter(token => token.length > 2 && !NAME_STOP_WORDS.includes(token))
}

/**
 * Check-script pairs whose names share two or more concern tokens. ADVISORY
 * ONLY, and it stays that way: `agent/config-is-hardened` and
 * `publish-config-is-hardened` share two tokens and are different concerns, so
 * a name cannot decide semantic duplication. The value is prior art at the
 * moment of writing a new check — the enforcer that already covers the concern
 * is the one nobody searched for.
 */
export function findCheckNameNeighbors(
  names: readonly string[],
): Array<{ a: string; b: string; shared: string[] }> {
  const out: Array<{ a: string; b: string; shared: string[] }> = []
  for (let i = 0, { length } = names; i < length; i += 1) {
    const aTokens = new Set(nameTokens(names[i]!))
    for (let j = i + 1; j < length; j += 1) {
      const shared = nameTokens(names[j]!).filter(token => aTokens.has(token))
      if (shared.length >= 2) {
        out.push({ a: names[i]!, b: names[j]!, shared })
      }
    }
  }
  return out
}

/**
 * The `event` a hook's `defineHook` declares, read from source text. Undefined
 * reads as "cannot prove different", so the pair still reports.
 */
export async function declaredEvent(
  indexPath: string,
): Promise<string | undefined> {
  try {
    const mod = (await import(pathToFileURL(indexPath).href)) as {
      hook?: { event?: string | undefined } | undefined
    }
    return mod.hook?.event
  } catch {
    return undefined
  }
}

/**
 * Keep only the collisions whose guard and nudge bind the same event.
 */
export async function sameEventCollisions(
  hooksDir: string,
  bases: readonly string[],
): Promise<string[]> {
  const kept: string[] = []
  for (let i = 0, { length } = bases; i < length; i += 1) {
    const base = bases[i]!
    const guardEvent = await declaredEvent(
      path.join(hooksDir, `${base}-guard`, 'index.mts'),
    )
    const nudgeEvent = await declaredEvent(
      path.join(hooksDir, `${base}-nudge`, 'index.mts'),
    )
    if (
      guardEvent === undefined ||
      nudgeEvent === undefined ||
      guardEvent === nudgeEvent
    ) {
      kept.push(base)
    }
  }
  return kept
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const hooksDir = sharedClaudeHooksKeelPath(REPO_ROOT)
  const names = listHookNames(hooksDir)
  const { exactCollisions: namedCollisions, prefixPairs } = findOverlap(names)
  const exactCollisions = await sameEventCollisions(hooksDir, namedCollisions)

  if (exactCollisions.length) {
    logger.fail(
      '[check-hooks-have-no-guard-nudge-overlap] same-concern nudge + guard:',
    )
    for (let i = 0, { length } = exactCollisions; i < length; i += 1) {
      const base = exactCollisions[i]!
      logger.fail(
        `  ${base}-guard AND ${base}-nudge both exist — collapse to one (prefer the guard; -guard blocks, -nudge nudges, one surface per concern).`,
      )
    }
    process.exitCode = 1
  }

  if (!quiet && prefixPairs.length) {
    logger.warn(
      '[check-hooks-have-no-guard-nudge-overlap] shared-prefix pairs (advisory — verify they are distinct concerns, not a latent duplicate):',
    )
    for (let i = 0, { length } = prefixPairs; i < length; i += 1) {
      const pair = prefixPairs[i]!
      logger.warn(`  • ${pair.guard} / ${pair.nudge} (prefix "${pair.prefix}")`)
    }
  }

  if (!quiet) {
    const checkNames = listCheckNames(sharedScriptsKeelCheckPath(REPO_ROOT))
    const neighbors = findCheckNameNeighbors(checkNames)
    if (neighbors.length) {
      logger.warn(
        `[check-hooks-have-no-guard-nudge-overlap] ${neighbors.length} check-name neighbour pair(s) (advisory — read the neighbour before adding a new enforcer for the same concern):`,
      )
      for (let i = 0, { length } = neighbors; i < length; i += 1) {
        const pair = neighbors[i]!
        logger.warn(
          `  • ${pair.a} / ${pair.b} (shared: ${pair.shared.join(', ')})`,
        )
      }
    }
  }

  if (!quiet && !exactCollisions.length) {
    debugNs(
      'keel:check',
      `[check-hooks-have-no-guard-nudge-overlap] no same-concern nudge/guard duplicates across ${names.length} hooks.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies no concern carries both a -guard and a -nudge hook for the same base name',
  help: `Usage: node scripts/vowen/check/hooks-have-no-guard-nudge-overlap.mts [flags]

  --quiet  suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
