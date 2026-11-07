/**
 * @file Registry and immutable-tag gate before a nightly reserves a version.
 */

import { fetchCargoNightlyVersionChecked } from '../../registry/cargo/registry.mts'
import { fetchNpmNightlyVersionChecked } from '../../registry/npm/registry.mts'
import { rootPath, runCapture } from '../../registry/shared.mts'
import { decideNightlyRelease } from './decision.mts'

import type { RegistryLatestRead } from '../../lib/release-anchor.mts'
import type { NightlyReleaseDecision } from './decision.mts'

export type NightlyEcosystem = 'cargo' | 'npm'

export interface NightlyPlanInput {
  readonly date: string
  readonly ecosystem: NightlyEcosystem
  readonly manifestVersion?: string | undefined
  readonly name: string
  readonly targetVersion: string
}

export interface NightlyPlanDeps {
  readonly currentTree: () => Promise<string>
  readonly previousVersion: (
    name: string,
    targetVersion: string,
    ecosystem: NightlyEcosystem,
  ) => Promise<RegistryLatestRead>
  readonly publishedTree: (version: string) => Promise<string>
}

/**
 * Keep a committed prerelease target; otherwise plan the next minor line.
 */
export function nightlyTargetFromManifest(version: string): string {
  // A version hint or prior nightly already names the next stable target.
  const hint =
    /^(\d+\.\d+\.\d+)-(?:nightly\.\d{8}\.[1-9]\d*|prerelease)$/u.exec(version)
  if (hint) {
    return hint[1]!
  }
  // Capture major and minor fields of an exact stable SemVer core.
  const stable = /^(\d+)\.(\d+)\.\d+$/u.exec(version)
  if (!stable) {
    throw new Error(
      `Invalid nightly base. Where: release manifest. Saw ${version}; wanted stable X.Y.Z or a committed prerelease hint. Fix: repair the manifest version.`,
    )
  }
  const nextMinor = Number(stable[2]) + 1
  if (!Number.isSafeInteger(nextMinor)) {
    throw new Error(
      'Nightly target overflow. Where: release manifest. Saw an unsafe minor version. Fix: repair the manifest version.',
    )
  }
  return `${stable[1]}.${nextMinor}.0`
}

/**
 * Registry state and the prior release tag must both be readable to publish.
 */
export async function planNightlyRelease(
  input: NightlyPlanInput,
  deps: NightlyPlanDeps,
): Promise<NightlyReleaseDecision> {
  const registry = await deps.previousVersion(
    input.name,
    input.targetVersion,
    input.ecosystem,
  )
  if (!registry.reachable) {
    throw new Error(
      `Nightly registry unavailable. Where: ${input.ecosystem} ${input.name}. Saw no trusted version ledger; wanted a readable registry. Fix: restore registry access and retry.`,
    )
  }
  if (
    input.manifestVersion?.includes('-nightly.') &&
    registry.latest !== input.manifestVersion
  ) {
    return {
      reason: `Nightly ${input.manifestVersion} is reserved but not published; await approval or repair the reservation.`,
    }
  }
  const sameLine = registry.latest?.startsWith(
    `${input.targetVersion}-nightly.`,
  )
  const previous = sameLine
    ? {
        publishedTreeSha: await deps.publishedTree(registry.latest!),
        version: registry.latest!,
      }
    : undefined
  return decideNightlyRelease({
    currentTreeSha: await deps.currentTree(),
    date: input.date,
    previous,
    targetVersion: input.targetVersion,
  })
}

/**
 * Read the prior nightly through its immutable v-version tag.
 */
export async function readPublishedNightlyTree(
  version: string,
): Promise<string> {
  if (!/^\d+\.\d+\.\d+-nightly\.\d{8}\.[1-9]\d*$/u.test(version)) {
    throw new Error(
      `Invalid published nightly. Where: release tag. Saw ${version}; wanted a dated nightly version. Fix: repair the registry dist-tag.`,
    )
  }
  const fetched = await runCapture(
    'git',
    ['fetch', '--no-tags', 'origin', `refs/tags/v${version}`],
    rootPath,
  )
  if (fetched.code !== 0) {
    throw new Error(
      `Previous nightly tag missing. Where: v${version}. Saw git fetch exit ${fetched.code}; wanted the immutable published tag. Fix: restore the tag before publishing.`,
    )
  }
  const tree = await runCapture(
    'git',
    ['rev-parse', 'FETCH_HEAD^{tree}'],
    rootPath,
  )
  if (tree.code !== 0 || !/^[a-f\d]{40}$/u.test(tree.stdout.trim())) {
    throw new Error(
      `Previous nightly tree unreadable. Where: v${version}. Saw an invalid Git tree; wanted a full SHA. Fix: repair the release tag.`,
    )
  }
  return tree.stdout.trim()
}

export async function currentNightlyTree(): Promise<string> {
  const tree = await runCapture('git', ['rev-parse', 'HEAD^{tree}'], rootPath)
  if (tree.code !== 0 || !/^[a-f\d]{40}$/u.test(tree.stdout.trim())) {
    throw new Error(
      'Current nightly tree unreadable. Where: HEAD. Saw an invalid Git tree; wanted a full SHA. Fix: check out the default branch before planning.',
    )
  }
  return tree.stdout.trim()
}

export const NIGHTLY_PLAN_DEPS: NightlyPlanDeps = {
  currentTree: currentNightlyTree,
  previousVersion: async (name, target, ecosystem) =>
    ecosystem === 'npm'
      ? await fetchNpmNightlyVersionChecked(name)
      : await fetchCargoNightlyVersionChecked(name, target),
  publishedTree: readPublishedNightlyTree,
}
