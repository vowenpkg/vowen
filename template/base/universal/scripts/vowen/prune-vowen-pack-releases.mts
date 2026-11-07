#!/usr/bin/env node
/**
 * @file Prune the `keel-pack-<sha>` GitHub Releases series. The keel fetcher
 *   reads the pack from GHCR (`ghcr-fetch.mts`), so the Releases series it used
 *   to read is dead output that grows one entry per cascade. This deletes the
 *   old ones and keeps the newest few as a hand-inspection window. GHCR is the
 *   durable pack store; members resolve the verified green channel and need no
 *   committed immutable ref. A release without a matching GHCR artifact is
 *   held by default because its release assets may be the only surviving copy.
 *   `--drop-unmirrored` explicitly overrides that safeguard. Scoped to the
 *   `keel-pack-` tag prefix. A `v<semver>` release
 *   is a member's real published artifact and is never a candidate, so pointing
 *   this at a repo with a semver series deletes nothing. Usage: node
 *   scripts/vowen/prune-vowen-pack-releases.mts [--repo owner/name] [--keep N]
 *   [--dry-run] [--json].
 */

import process from 'node:process'
import { createHash } from 'node:crypto'

import { parseArgs } from 'node:util'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { sleep } from '@fleet/lib-stable/promises/timers'

import { REPO_ROOT } from './paths.mts'
import { runCapture } from './registry/shared.mts'

import { ghcrContainerVersionsPath } from './github/ghcr-package.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getDefaultLogger()

export const DEFAULT_REPO = 'example-org/vowen'
// The GHCR package the keel fetcher actually reads.
export const GHCR_PACKAGE = 'keel/public/keel-pack'
export const KEEP_DEFAULT = 5
export const TAG_PREFIX = 'keel-pack-'
// Pace deletes so the shared token's secondary rate limit is not tripped.
export const PACE_MS = 400

export interface PrunePlan {
  /**
   * Releases to delete, oldest first.
   */
  readonly doomed: string[]
  /**
   * Kept because they are inside the newest-N window.
   */
  readonly kept: string[]
  /**
   * Kept because GHCR has no pack for them.
   */
  readonly missingFromGhcr: string[]
}

export interface PlanPruneOptions {
  /**
   * Also delete releases GHCR has no copy of, including their remaining
   * release assets and Git tags.
   */
  readonly dropUnmirrored?: boolean | undefined
}

export interface FormatPlanOptions {
  readonly dryRun?: boolean | undefined
}

/**
 * Whether a release tag belongs to the pack series this script prunes.
 */
export function isPackTag(tag: string): boolean {
  return tag.startsWith(TAG_PREFIX) && tag.length > TAG_PREFIX.length
}

/**
 * Map a legacy pack release tag to its immutable GHCR build tag.
 */
export function ghcrTagForPackRelease(tag: string): string | undefined {
  if (!isPackTag(tag)) {
    return undefined
  }
  const revision = tag.slice(TAG_PREFIX.length)
  if (!/^[0-9a-f]{40}$/u.test(revision)) {
    return undefined
  }
  const hash = createHash('sha256').update(revision).digest('hex')
  return `build-${hash}`
}

/**
 * Split pack releases into keep, delete, and hold-because-GHCR-lacks-it.
 *
 * `tags` arrives newest first, matching `gh release list`. Non-pack tags are
 * dropped before any of this, so a member's semver series cannot be planned for
 * deletion by an off-by-one in the window.
 */
export function planPrune(
  tags: readonly string[],
  ghcrTags: ReadonlySet<string>,
  keep: number,
  options?: PlanPruneOptions | undefined,
): PrunePlan {
  const opts = { __proto__: null, ...options } as PlanPruneOptions
  const dropUnmirrored = opts.dropUnmirrored === true
  const packTags = tags.filter(isPackTag)
  const window = Math.max(keep, 0)
  const kept = packTags.slice(0, window)
  const candidates = packTags.slice(window)
  const doomed: string[] = []
  const missingFromGhcr: string[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const tag = candidates[i]!
    if (ghcrTags.has(ghcrTagForPackRelease(tag) ?? '')) {
      doomed.push(tag)
      continue
    }
    if (dropUnmirrored) {
      doomed.push(tag)
    } else {
      missingFromGhcr.push(tag)
    }
  }
  // Oldest first, so an interrupted run has removed the least useful entries.
  doomed.reverse()
  return { doomed, kept, missingFromGhcr }
}

/**
 * Release tags in the repo, newest first.
 */
export async function listReleaseTags(repo: string): Promise<string[]> {
  const r = await runCapture(
    'gh',
    [
      'release',
      'list',
      '--repo',
      repo,
      '--limit',
      '500',
      '--json',
      'tagName',
      '--jq',
      '.[].tagName',
    ],
    REPO_ROOT,
  )
  if (r.code !== 0) {
    throw new Error(`gh release list failed for ${repo} (exit ${r.code})`)
  }
  return r.stdout.split(/\r?\n/).filter(Boolean)
}

/**
 * Every tag GHCR holds for the keel pack package.
 */
export async function listGhcrTags(owner: string): Promise<Set<string>> {
  const r = await runCapture(
    'gh',
    [
      'api',
      '--paginate',
      ghcrContainerVersionsPath(owner, GHCR_PACKAGE),
      '--jq',
      '.[].metadata.container.tags[]',
    ],
    REPO_ROOT,
  )
  if (r.code !== 0) {
    throw new Error(
      `gh api could not read GHCR versions for ${GHCR_PACKAGE} (exit ${r.code})`,
    )
  }
  return new Set(r.stdout.split(/\r?\n/).filter(Boolean))
}

export async function deleteRelease(repo: string, tag: string): Promise<void> {
  const r = await runCapture(
    'gh',
    [
      'release',
      'delete',
      tag,
      '--repo',
      repo,
      '--yes',
      // The pack tag is the release's reason to exist, so it goes with it.
      '--cleanup-tag',
    ],
    REPO_ROOT,
  )
  if (r.code !== 0) {
    throw new Error(`gh release delete failed for ${tag} (exit ${r.code})`)
  }
}

export function formatPlan(
  plan: PrunePlan,
  options?: FormatPlanOptions | undefined,
): string {
  const opts = { __proto__: null, ...options } as FormatPlanOptions
  const verb = opts.dryRun === true ? 'would delete' : 'deleting'
  const lines = [
    `${verb} ${plan.doomed.length} keel-pack release(s); keeping the newest ${plan.kept.length}.`,
  ]
  if (plan.missingFromGhcr.length > 0) {
    lines.push(
      `held ${plan.missingFromGhcr.length} release(s) whose pack is absent from GHCR.`,
      'Each is the only copy of that pack. Pass --drop-unmirrored to delete them',
      'anyway, which deletes the remaining release assets and Git tag.',
    )
  }
  return lines.join('\n')
}

export async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      'drop-unmirrored': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      json: { type: 'boolean' },
      keep: { type: 'string' },
      repo: { type: 'string' },
    },
    strict: false,
  })
  const repo =
    typeof values['repo'] === 'string' ? values['repo'] : DEFAULT_REPO
  const dryRun = values['dry-run'] === true
  const parsedKeep = Number(values['keep'])
  const keep =
    Number.isInteger(parsedKeep) && parsedKeep >= 0 ? parsedKeep : KEEP_DEFAULT
  const owner = repo.split('/')[0]!

  let plan: PrunePlan
  try {
    const { 0: tags, 1: ghcrTags } = await Promise.all([
      listReleaseTags(repo),
      listGhcrTags(owner),
    ])
    if (ghcrTags.size === 0) {
      logger.fail(
        `GHCR returned no tags for ${GHCR_PACKAGE}. Refusing to prune: no durable pack copy is confirmed. Check that \`gh auth status\` has read:packages, then re-run.`,
      )
      return 1
    }
    plan = planPrune(tags, ghcrTags, keep, {
      dropUnmirrored: values['drop-unmirrored'] === true,
    })
  } catch (e) {
    logger.fail(`Could not read the release or GHCR state: ${errorMessage(e)}`)
    return 1
  }

  if (values['json'] === true) {
    logger.log(JSON.stringify({ ...plan, dryRun, keep, repo }, undefined, 2))
    return 0
  }

  logger.log(formatPlan(plan, { dryRun }))
  if (dryRun || plan.doomed.length === 0) {
    return 0
  }

  let deleted = 0
  for (let i = 0, { length } = plan.doomed; i < length; i += 1) {
    const tag = plan.doomed[i]!
    try {
      await deleteRelease(repo, tag)
      deleted += 1
    } catch (e) {
      // Report and continue: one refusal must not strand the rest of the sweep.
      logger.warn(`could not delete ${tag}: ${errorMessage(e)}`)
    }
    if (i + 1 < length) {
      await sleep(PACE_MS)
    }
  }
  logger.success(
    `Deleted ${deleted} of ${plan.doomed.length} keel-pack release(s) from ${repo}.`,
  )
  return deleted === plan.doomed.length ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'prunes the dead keel-pack GitHub Releases series, keeping the newest few',
  help: `Usage: node scripts/vowen/prune-vowen-pack-releases.mts [flags]

  --repo owner/name    repo to prune (default ${DEFAULT_REPO})
  --keep N             keep the newest N pack releases (default ${KEEP_DEFAULT})
  --drop-unmirrored    also delete releases GHCR has no copy of
  --dry-run            report the plan without deleting
  --json               emit the plan as JSON

GHCR is the durable pack store. A release with no GHCR copy is held unless
--drop-unmirrored is explicitly passed. Only ${TAG_PREFIX}* tags are candidates;
a v<semver> release is never touched.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
