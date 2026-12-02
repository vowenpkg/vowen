import { describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/guard.mts', () => ({
  block: (message: string) => message,
  defineHook: (hook: unknown) => hook,
  editGuard: (check: unknown) => check,
  runHook: () => undefined,
}))
vi.mock('../../shared/repo-test-home.mts', () => ({
  isRepoTestHome: () => false,
}))
vi.mock('../../shared/transcript.mts', () => ({
  bypassPhrasePresent: () => false,
}))

import { isExemptPath } from '../../../../../../../../packages/ai/catalog/hooks/vowen/prefer-async-spawn-guard/index.mts'

describe('prefer-async-spawn-guard exemptions', () => {
  it('exempts only the Vowen child-process helper', () => {
    expect(
      isExemptPath('/repo/.claude/hooks/vowen/shared/child-process.mts'),
    ).toBe(true)
    expect(
      isExemptPath('/repo/.claude/hooks/vowen/repo-map-refresh/index.mts'),
    ).toBe(false)
    expect(isExemptPath('/repo/.claude/hooks/vowen/shared/guard.mts')).toBe(
      false,
    )
  })
})
