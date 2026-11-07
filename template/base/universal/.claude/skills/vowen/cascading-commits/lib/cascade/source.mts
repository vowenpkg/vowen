import { realpathSync } from 'node:fs'
import path from 'node:path'
import {
  isKeelPackProducerSlug,
  probeMembership,
} from '../../../../../../scripts/vowen/member/vowen-membership.mts'
import { assertLiveCascadeSource } from './pack-source.mts'
import { gitCascade } from './process.mts'
import {
  isKeelOwnerRepo,
  ownerRepoFromRemoteUrl,
} from '../../../../../hooks/vowen/_shared/vowen-repos.mts'

export function resolveCascadeSourceRoot(
  requestedRoot: string,
  revision: string,
): string {
  const sourceRoot = realpathSync(requestedRoot)
  const membership = probeMembership(sourceRoot)
  const ownerRepo =
    membership.originUrl === undefined
      ? undefined
      : ownerRepoFromRemoteUrl(membership.originUrl)
  if (
    !membership.member ||
    !isKeelPackProducerSlug(membership.slug) ||
    ownerRepo === undefined ||
    !isKeelOwnerRepo(ownerRepo)
  ) {
    throw new Error(
      `Cascade source is invalid. Where: ${sourceRoot}. Saw a different or unknown origin; wanted the roster keel-pack producer. Fix: supply the Keel source checkout.`,
    )
  }
  assertLiveCascadeSource(
    revision,
    gitCascade(sourceRoot, ['rev-parse', 'HEAD']),
    gitCascade(sourceRoot, ['status', '--porcelain', '--', 'template/']),
  )
  const checkout = gitCascade(sourceRoot, [
    'status',
    '--porcelain',
    '--untracked-files=no',
  ])
  if (checkout.status !== 0 || checkout.stdout.trim()) {
    throw new Error(
      `Cascade source changed. Where: ${sourceRoot}. Saw an unreadable or dirty tracked checkout; wanted the committed source executables. Fix: use a clean exact-source worktree.`,
    )
  }
  return sourceRoot
}

export function cascadeSourcePaths(sourceRoot: string) {
  return {
    __proto__: null,
    cleanupScript: path.join(sourceRoot, 'scripts/vowen/cleanup-stranded.mts'),
    syncScript: path.join(sourceRoot, 'scripts/repo/sync.mts'),
  }
}
