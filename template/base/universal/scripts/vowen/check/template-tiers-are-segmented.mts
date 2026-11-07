// Keel check — every template tier splits into `conditional/` + `universal/`,
// with nothing loose between them.
//
// The tiers under `template/` are the cascade's source layers. A reader asking
// "does this file reach every member, or only one that declares a capability?"
// currently has to trace the manifest, because the answer lives in metadata
// rather than in the path. Two exhaustive subdirs put the answer in the path:
//
//   template/<tier>/conditional/<capability>/...   gated
//   template/<tier>/universal/...                  every member
//
// EXHAUSTIVE is the load-bearing half. A file loose at a tier root belongs to
// neither bucket, so the shape stops answering the question it exists to
// answer. This check refuses a loose file for that reason, not for tidiness.
//
// Usage: node scripts/vowen/check/template-tiers-are-segmented.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The two buckets every tier root may contain, and nothing else.
 */
export const TIER_BUCKETS: readonly string[] = ['conditional', 'universal']

/**
 * The tier directories under `template/`. `overrides` is deliberately absent:
 * it retires into each member's own repo rather than segmenting.
 */
export const TEMPLATE_TIERS: readonly string[] = ['base', 'generated', 'preset']

/**
 * Entries a tier root may carry that are neither bucket nor content.
 */
const IGNORED_ROOT_ENTRIES = new Set(['.DS_Store'])

export interface TierFinding {
  readonly tier: string
  readonly looseEntries: readonly string[]
  readonly missingBuckets: readonly string[]
}

/**
 * Grade one tier root. Returns undefined when the tier is absent — a repo that
 * does not carry a tier has nothing to segment, which is not a failure.
 * Pure over the filesystem, so it unit-tests with temp dirs.
 */
export function gradeTier(
  templateDir: string,
  tier: string,
): TierFinding | undefined {
  const tierDir = path.join(templateDir, tier)
  if (!existsSync(tierDir)) {
    return undefined
  }
  let entries: string[]
  try {
    entries = readdirSync(tierDir)
  } catch {
    return undefined
  }
  const loose: string[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (IGNORED_ROOT_ENTRIES.has(entry) || TIER_BUCKETS.includes(entry)) {
      continue
    }
    loose.push(entry)
  }
  // Only LOOSE entries fail. A tier whose content is entirely universal has no
  // conditional/ to create, and forcing one means an empty dir plus a
  // placeholder file to keep git from dropping it — noise that teaches nobody
  // anything. The property worth gating is that every entry sits in one bucket
  // or the other, which is what "nothing loose between them" means.
  if (!loose.length) {
    return undefined
  }
  return {
    looseEntries: loose.toSorted(),
    missingBuckets: TIER_BUCKETS.filter(
      b => !existsSync(path.join(tierDir, b)),
    ),
    tier,
  }
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const templateDir = path.join(REPO_ROOT, 'template')
  if (!existsSync(templateDir)) {
    if (!quiet) {
      debugNs(
        'keel:check',
        '[check-template-tiers-are-segmented] no template/ here (not the producer).',
      )
    }
    return
  }
  const unexpected: TierFinding[] = []
  for (let i = 0, { length } = TEMPLATE_TIERS; i < length; i += 1) {
    const tier = TEMPLATE_TIERS[i]!
    const finding = gradeTier(templateDir, tier)
    if (finding) {
      unexpected.push(finding)
    }
  }
  if (!unexpected.length) {
    if (!quiet) {
      debugNs(
        'keel:check',
        `[check-template-tiers-are-segmented] every tier splits into ${TIER_BUCKETS.join(' + ')}.`,
      )
    }
    return
  }
  if (unexpected.length) {
    logger.fail('[check-template-tiers-are-segmented] a tier is not segmented:')
    logger.group()
    for (
      let i = 0, { length: findingCount } = unexpected;
      i < findingCount;
      i += 1
    ) {
      const finding = unexpected[i]!
      if (finding.missingBuckets.length) {
        logger.fail(
          `template/${finding.tier}/ is missing ${finding.missingBuckets.join(' and ')}`,
        )
      }
      if (finding.looseEntries.length) {
        logger.fail(
          `template/${finding.tier}/ carries ${finding.looseEntries.length} loose entr(ies): ${finding.looseEntries.join(', ')}`,
        )
      }
    }
    logger.error(
      'What: a file at a tier root belongs to neither bucket, so the path stops saying whether it reaches every member.',
    )
    logger.error('Fix: move it under conditional/<capability>/ or universal/.')
    logger.groupEnd()
  }
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that every template tier splits into conditional/ + universal/',
  help: `Usage: node scripts/vowen/check/template-tiers-are-segmented.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
