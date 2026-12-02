import { originRepoSlug } from '../../../../packages/ai/catalog/hooks/vowen/_shared/push/admin.mts'
import { loadRosterFromRepo } from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'
import type { VowenRepo } from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'
import { readRepositoryAdminAccess } from '../../github/admin/access.mts'
import type { RepositoryAdminAccess } from '../../github/admin/access.mts'
import { resolveDefaultBranch } from '../../../../packages/ai/catalog/hooks/vowen/_shared/git/branch.mts'
import { selectHistoryPolicy } from './policy.mts'
import type { HistoryPolicy } from './policy.mts'

export interface HistoryPolicyContext {
  readonly policy: HistoryPolicy
  readonly access?: RepositoryAdminAccess | undefined
  readonly branch?: string | undefined
  readonly repository?: VowenRepo | undefined
  readonly repositorySlug?: string | undefined
}

export function readRepositoryHistoryPolicy(
  repoRoot: string,
  options: {
    readonly refresh?: boolean | undefined
    readonly now?: number | undefined
  } = {},
): HistoryPolicyContext {
  try {
    const slug = originRepoSlug(repoRoot)
    const { 0: owner, 1: name } = slug.split('/')
    if (!owner || !name) {
      return {
        policy: { mode: 'none', reason: 'A matching origin is required.' },
      }
    }
    const roster = loadRosterFromRepo(repoRoot)
    const repository = roster?.repos.find(
      entry =>
        (entry.owner ?? 'example-org').toLowerCase() === owner.toLowerCase() &&
        entry.name.toLowerCase() === name.toLowerCase(),
    )
    if (!repository) {
      return {
        policy: { mode: 'none', reason: 'Repository is not a vowen member.' },
      }
    }
    const access = readRepositoryAdminAccess({
      host: 'github.com',
      owner,
      repo: name,
      ...options,
    })
    const branch = access?.branch ?? resolveDefaultBranch(repoRoot)
    return {
      policy: selectHistoryPolicy({
        rosterMember: true,
        repository: slug,
        visibility: access?.visibility,
        squashOptIn: repository.optIns?.includes('squash-history') === true,
        destinationsMatch: true,
      }),
      access,
      branch,
      repository,
      repositorySlug: slug,
    }
  } catch {
    return {
      policy: { mode: 'none', reason: 'History policy is unavailable.' },
    }
  }
}
