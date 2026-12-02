import type { GitRunner } from './commit-history.mts'

export interface CandidateContext {
  readonly githubActions?: string | undefined
  readonly githubEventName?: string | undefined
  readonly githubHeadRef?: string | undefined
  readonly githubRef?: string | undefined
}

function githubCandidateBranch(context: CandidateContext): string | undefined {
  if (context.githubActions !== 'true') {
    return undefined
  }
  if (
    context.githubEventName === 'pull_request' ||
    context.githubEventName === 'pull_request_target'
  ) {
    return context.githubHeadRef
  }
  const branchPrefix = 'refs/heads/'
  if (
    context.githubEventName === 'push' &&
    context.githubRef?.startsWith(branchPrefix)
  ) {
    return context.githubRef.slice(branchPrefix.length)
  }
  return undefined
}

export async function resolveCandidateBranch(
  git: GitRunner,
  context: CandidateContext = {},
): Promise<string | undefined> {
  const local = await git(['symbolic-ref', '--quiet', 'HEAD'])
  if (local.ok && local.stdout.trim()) {
    const ref = local.stdout.trim()
    const headPrefix = 'refs/heads/'
    if (ref.startsWith(headPrefix)) {
      return ref.slice(headPrefix.length)
    }
    return undefined
  }

  const candidate = githubCandidateBranch(context)
  if (!candidate) {
    return undefined
  }
  if (candidate.startsWith('-') || candidate.includes('@{-')) {
    return undefined
  }
  const branchRef = `refs/heads/${candidate}`
  const valid = await git(['check-ref-format', branchRef])
  return valid.ok ? candidate : undefined
}
