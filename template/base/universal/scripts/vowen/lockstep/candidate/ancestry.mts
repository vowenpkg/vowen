import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { gitIn } from '../git.mts'

export interface LockstepAncestryOptions {
  baselineTag?: string | undefined
  offline?: boolean | undefined
  git?: typeof gitIn | undefined
}

function mergeBase(
  checkout: string,
  baseline: string,
  candidate: string,
  git: typeof gitIn,
): string | undefined {
  try {
    return git(checkout, ['merge-base', baseline, candidate]).trim()
  } catch {
    return undefined
  }
}

export function fetchLockstepCandidateHistory(
  checkout: string,
  candidate: string,
  baselineTag: string,
): boolean {
  for (const boundary of [
    `--shallow-exclude=refs/tags/${baselineTag}`,
    '--deepen=1',
  ]) {
    const result = spawnSync(
      'git',
      [
        '-C',
        checkout,
        'fetch',
        '--quiet',
        '--no-tags',
        boundary,
        'origin',
        candidate,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30_000 },
    )
    if (result.error || result.status !== 0) {
      return false
    }
  }
  return true
}

export function resolveLockstepCandidateAncestry(
  checkout: string,
  baseline: string,
  candidate: string,
  { baselineTag, offline = false, git = gitIn }: LockstepAncestryOptions = {},
): string | undefined {
  const ancestor = mergeBase(checkout, baseline, candidate, git)
  if (ancestor === baseline || offline || !baselineTag) {
    return ancestor
  }
  if (
    git(checkout, ['rev-parse', '--is-shallow-repository']).trim() !== 'true'
  ) {
    return ancestor
  }
  if (!fetchLockstepCandidateHistory(checkout, candidate, baselineTag)) {
    return undefined
  }
  return mergeBase(checkout, baseline, candidate, git)
}
