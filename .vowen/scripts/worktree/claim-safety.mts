import { lstatSync } from 'node:fs'
import path from 'node:path'

import {
  claimConflicts,
  claimStoreRoot,
  listActorClaims,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import { resolveWorktreePath } from '../git/worktree.mts'

function canonicalClaimPath(target: string): string {
  let current = path.resolve(target)
  const missing: string[] = []
  for (;;) {
    try {
      lstatSync(current)
      return path.join(resolveWorktreePath(current), ...missing.toReversed())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error
      }
      const parent = path.dirname(current)
      if (parent === current) {
        return path.resolve(target)
      }
      missing.push(path.basename(current))
      current = parent
    }
  }
}

export async function inspectWorktreeClaims(config: {
  candidatePath: string
  deadline: number
  retainedPaths: readonly string[]
}): Promise<'active' | 'unverified' | undefined> {
  if (Date.now() >= config.deadline) {
    return 'unverified'
  }
  try {
    const target = canonicalClaimPath(config.candidatePath)
    const roots = new Set([config.candidatePath, ...config.retainedPaths])
    const stores = new Set([...roots].map(root => claimStoreRoot(root)))
    stores.add(claimStoreRoot(undefined))
    let active = false
    for (const store of stores) {
      if (Date.now() >= config.deadline) {
        return 'unverified'
      }
      const claims = listActorClaims(store).map(actor => ({
        ...actor,
        claims: actor.claims.map(claim => ({
          ...claim,
          path: canonicalClaimPath(claim.path),
        })),
      }))
      active ||=
        claimConflicts(claims, target, {
          now: Date.now(),
          selfActorId: undefined,
        }).length > 0
    }
    return active ? 'active' : undefined
  } catch {
    return 'unverified'
  }
}
