import { isGeneratedArtifactName } from '../../../../scripts/vowen/constants/generated-globs.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

// Tracked-but-generated paths that live inside source areas yet are never
// hand-authored — a formatter/build/lockfile step writes them. Neither the
// auto-lander nor a human commits them by hand; their generator owns them.
export const GENERATED_PATTERNS = [
  /(?:^|\/)pnpm-lock\.yaml$/,
  /(?:^|\/)(?:build|dist|coverage|coverage-isolated)\//,
]

/**
 * True for a tracked-but-generated path (lockfile, hook bundle, build/coverage
 * output) that sits in a source area but is machine-written, not authored.
 * Pure.
 */
export function isGenerated(p: string): boolean {
  const np = normalizePath(p)
  if (isGeneratedArtifactName(np)) {
    return true
  }
  for (let i = 0, { length } = GENERATED_PATTERNS; i < length; i += 1) {
    const re = GENERATED_PATTERNS[i]!
    if (re.test(np)) {
      return true
    }
  }
  return false
}

/**
 * True for a porcelain status that marks an UNMERGED (conflicted) path:
 * any `U`, or the both-added/both-deleted pairs `AA`/`DD`. Never auto-commit
 * one — an unresolved conflict must be resolved by a human, not landed. Pure.
 */
export function isUnmerged(status: string): boolean {
  return status.includes('U') || status === 'AA' || status === 'DD'
}
