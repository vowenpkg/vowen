#!/usr/bin/env node
/*
 * @file Assertion: a pipeline `release` receipt claiming DONE is matched by the
 *   two refs it claims to have created — the `v<version>` tag on origin and a
 *   PUBLISHED (undrafted) GitHub release.
 *
 *   A receipt is a claim, not evidence. The release stage writes one, and every
 *   later resume reads it to decide whether the tag + release leg still has
 *   work; when the receipt outlives the truth, the resume reports "release
 *   already satisfied by a current receipt — done." and the version stays
 *   tagless forever, because nothing ever looks again. @fleet/lib
 *   7.0.0 and 7.0.1 both went public on npm in exactly that state.
 *
 *   This gate closes the loop from the other side: it re-derives the verdict
 *   from the world instead of the file, so a lying receipt fails loudly here
 *   even when the pipeline never runs again. It reads the active receipt only
 *   and does not audit prior releases.
 *
 *   Scope: the pipeline state file under `.cache/` — per-machine runtime state,
 *   never tracked. No state file, no receipt, or a dry-run/failed/blocked
 *   receipt asserts nothing (vacuous pass, stated out loud). Fail-OPEN on every
 *   unreadable source (no gh auth, no origin, offline): an unreadable source is
 *   un-checkable, not a violation — the same posture as its sibling.
 *
 *   Exit codes: 0 — the receipt matches observable state, or nothing is
 *   checkable; 1 — a receipt claims a release that does not exist.
 *
 *   Usage: node scripts/vowen/check/release-receipts-match-observable-state.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { loadKeelConfig, REPO_ROOT } from '../paths.mts'
import { githubReleaseEnabled } from '../release/github/config.mts'
import { fetchRegistryReleaseState } from '../registry/npm/registry.mts'
import { probeReleaseMarkers } from '../release/pipeline/release-runners/release-markers.mts'
import { loadState, statePath } from '../release/pipeline/state.mts'
import { formatReleaseGapFailure } from '../release/gap-recovery.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { StageReceipt } from '../release/pipeline/state.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Whether a `release` receipt is CLAIMING the leg is done. Only a real,
 * non-dry-run receipt that did not fail or block makes a claim worth auditing;
 * everything else already tells the truth about itself. Pure.
 */
export function receiptClaimsRelease(
  receipt: StageReceipt | undefined,
): boolean {
  return (
    !!receipt &&
    !receipt.dryRun &&
    receipt.status !== 'blocked' &&
    receipt.status !== 'failed'
  )
}

/**
 * Read-only capture used by the marker probe. Returns a non-zero code rather
 * than throwing, so an unavailable command reads as "unreadable" and the caller
 * fails open.
 */
export async function runCapture(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<{ code: number; stdout: string }> {
  try {
    const r = (await spawn(cmd, args, {
      cwd,
      stdio: 'pipe',
      stdioString: true,
    })) as { stdout?: string | undefined }
    return { code: 0, stdout: String(r?.stdout ?? '') }
  } catch {
    return { code: 1, stdout: '' }
  }
}

export async function main(): Promise<void> {
  const quiet = process.argv.includes('--quiet')
  const file = statePath(REPO_ROOT)
  const state = loadState(file)
  const receipt = state?.stages['release']
  const version = state?.targetVersion
  if (!state || !version || !receiptClaimsRelease(receipt)) {
    if (!quiet) {
      logger.log(
        'release-receipts-match-observable-state: no release receipt claiming done — nothing to assert.',
      )
    }
    return
  }
  if (receipt!.key !== version) {
    if (!quiet) {
      logger.log(
        `release-receipts-match-observable-state: the release receipt is keyed at ${receipt!.key}, not the target ${version} — a stale key never satisfies a resume, nothing to assert.`,
      )
    }
    return
  }
  if (!githubReleaseEnabled(loadKeelConfig(REPO_ROOT)?.value)) {
    await verifyNpmReceipt(state.packageName, version, { quiet })
    return
  }
  // gh auth is the one source whose absence must not read as a violation: an
  // unauthenticated `gh release view` cannot see a private repo's release.
  const auth = await runCapture('gh', ['auth', 'status'], REPO_ROOT)
  if (auth.code !== 0) {
    logger.log(
      'release-receipts-match-observable-state: skipped — gh unreadable (missing / unauthenticated).',
    )
    return
  }
  const markers = await probeReleaseMarkers({
    cwd: REPO_ROOT,
    runCapture,
    version,
  })
  if (markers.ok) {
    if (!quiet) {
      debugNs(
        'keel:check',
        `release-receipts-match-observable-state: the ${version} release receipt matches observable state (${markers.detail}).`,
      )
    }
    return
  }
  logger.error(
    `[release-receipts-match-observable-state] the release receipt for ${version} claims done, but the release does not exist:`,
  )
  logger.error(
    formatReleaseGapFailure({
      name: state.packageName,
      registry: 'npm',
      saw: `a ${receipt!.status} release receipt written ${receipt!.at}, while ${markers.detail}`,
      version,
      where: `${file} (the release-pipeline receipt store)`,
    }),
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that a release receipt claiming done is matched by the tag and published GitHub release',
  help: `Usage: node scripts/vowen/check/release-receipts-match-observable-state.mts [flags]
  --quiet   suppress the success line`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */

async function verifyNpmReceipt(
  name: string,
  version: string,
  config: { quiet: boolean },
): Promise<void> {
  const { quiet } = { __proto__: null, ...config } as typeof config
  const registry = await fetchRegistryReleaseState(name)
  if (!registry) {
    logger.warn(
      'release-receipts-match-observable-state: npm registry unreadable; receipt NOT VERIFIED.',
    )
  } else if (!registry.versions.includes(version)) {
    logger.error(
      `release-receipts-match-observable-state: ${name}@${version} is absent from npm despite a completed receipt. Verify registry publication before reconciling the receipt.`,
    )
    process.exitCode = 1
  } else if (!quiet) {
    debugNs(
      'keel:check',
      `release-receipts-match-observable-state: ${name}@${version} is published on npm.`,
    )
  }
}
