import path from 'node:path'
import { realpathSync } from 'node:fs'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

import { resolveRepoRoot } from './repo-root.mts'

export {
  addClaims,
  claimActorKey,
  claimConflicts,
  claimCovers,
  claimOverlaps,
  claimState,
  CLAIM_TTL_MS,
  handoffClaims,
  ownerOf,
  removeClaims,
} from './claims/model.mts'
export type {
  ActorClaims,
  ClaimEdit,
  ClaimOwner,
  ClaimState,
  ClaimStateConfig,
  HandoffResult,
  PathClaim,
} from './claims/model.mts'
export {
  adoptLegacyClaims,
  listActorClaims,
  mutateClaimStore,
  reconcileLegacyClaims,
} from './claims/store.mts'
export type {
  LegacyClaimAdoption,
  LegacyClaimAdoptionConfig,
  LegacyClaimAdoptionResult,
} from './claims/legacy-adoption.mts'
export { ClaimStoreError } from './claims/storage.mts'

function claimStoreAnchor(directory: string): string {
  try {
    return realpathSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
    return path.resolve(directory)
  }
}

export function claimStoreRoot(projectDir: string | undefined): string {
  if (projectDir) {
    return path.join(
      claimStoreAnchor(resolveRepoRoot(projectDir)),
      '.cache',
      'keel',
      'socket-claims',
    )
  }
  const temporary =
    getEnvValue('TMPDIR') ?? getEnvValue('TMP') ?? getEnvValue('TEMP') ?? '/tmp'
  return path.join(claimStoreAnchor(temporary), 'socket-claims')
}
