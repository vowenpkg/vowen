import { describe, expect, it, vi } from 'vitest'

const gitOut = vi.fn()
const currentBranch = vi.fn()
const isOneCommitPrBranch = vi.fn()
const branchHasOpenPr = vi.fn()
const pushPrTargets = vi.fn()
const originSlug = vi.fn()

vi.mock('../../../../../../../../packages/ai/catalog/hooks/vowen/shared/git-branch.mts', () => ({
  currentBranch: (...args: unknown[]) => currentBranch(...args),
  gitOut: (...args: unknown[]) => gitOut(...args),
}))
vi.mock('../../../../../../../../packages/ai/catalog/hooks/vowen/shared/one-commit-pr-branch.mts', () => ({
  isOneCommitPrBranch: (...args: unknown[]) => isOneCommitPrBranch(...args),
}))
vi.mock('../../../../../../../../packages/ai/catalog/hooks/vowen/shared/pr-open-for-branch.mts', () => ({
  branchHasOpenPr: (...args: unknown[]) => branchHasOpenPr(...args),
  pushPrTargets: (...args: unknown[]) => pushPrTargets(...args),
}))
vi.mock('../../../../../../../../packages/ai/catalog/hooks/vowen/shared/vowen/repos.mts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../../../../packages/ai/catalog/hooks/vowen/shared/vowen/repos.mts')>()),
  originSlug: (...args: unknown[]) => originSlug(...args),
}))
vi.mock('../../../../../../../../packages/ai/catalog/hooks/vowen/shared/guard.mts', () => ({
  bashGuard: (check: unknown) => check,
  block: (message: string) => message,
  defineHook: (hook: unknown) => hook,
  runHook: () => undefined,
}))

import {
  acceptedBypassPhrases,
  hasOneCommitOpenPr,
  isOneCommitPrPush,
  resolvePushTarget,
} from '../../../../../../../../packages/ai/catalog/hooks/vowen/no-non-vowen-push-guard/index.mts'

describe('no-non-vowen-push-guard helpers', () => {
  it('accepts scoped repo names and the session-wide push bypass', () => {
    expect(acceptedBypassPhrases(['nubjs/nub', 'nub'])).toEqual([
      'Allow push bypass',
      'Allow push bypass: nubjs/nub',
      'Allow push bypass: nub',
    ])
  })

  it('allows a one-commit branch pushed to its origin with the branch ref', () => {
    currentBranch.mockReturnValue('feature')
    isOneCommitPrBranch.mockReturnValue(true)

    expect(isOneCommitPrPush('git push origin feature', '/repo')).toBe(true)
  })

  it('rejects other push refs and branches that are not one-commit PR branches', () => {
    currentBranch.mockReturnValue('feature')
    isOneCommitPrBranch.mockReturnValue(true)
    expect(isOneCommitPrPush('git push origin feature:main', '/repo')).toBe(
      false,
    )
    isOneCommitPrBranch.mockReturnValue(false)
    expect(isOneCommitPrPush('git push origin feature', '/repo')).toBe(false)
  })

  it('resolves the remote owner and slug from an explicit push remote', () => {
    gitOut.mockReturnValue('git@github.com:NubJs/Nub.git')
    expect(resolvePushTarget('git push fork feature', '/repo')).toEqual({
      ownerRepo: 'NubJs/Nub',
      remoteName: 'fork',
      slug: 'nub',
    })
  })

  it('allows confirmed open PR branches but rejects protected branches', () => {
    pushPrTargets.mockReturnValue({
      branches: ['feature'],
      pushOwnerRepo: 'owner/repo',
      baseOwnerRepo: 'owner/base',
    })
    isOneCommitPrBranch.mockReturnValue(true)
    branchHasOpenPr.mockReturnValueOnce(true)
    expect(hasOneCommitOpenPr('git push origin feature', '/repo')).toBe(true)

    pushPrTargets.mockReturnValue({
      branches: ['main'],
      pushOwnerRepo: 'owner/repo',
      baseOwnerRepo: undefined,
    })
    expect(hasOneCommitOpenPr('git push origin main', '/repo')).toBe(false)
  })
})
