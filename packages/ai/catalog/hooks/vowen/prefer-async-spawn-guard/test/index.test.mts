import { describe, expect, it, vi } from 'vitest'

vi.mock('../../_shared/guard.mts', () => ({
  block: (message: string) => message,
  defineHook: (hook: unknown) => hook,
  editGuard: (check: unknown) => check,
  runHook: () => undefined,
}))
vi.mock('../../_shared/repo-test-home.mts', () => ({
  isRepoTestHome: () => false,
}))
vi.mock('../../_shared/transcript.mts', () => ({
  bypassPhrasePresent: () => false,
}))

import { isExemptPath } from '../index.mts'

describe('prefer-async-spawn-guard exemptions', () => {
  it('exempts only the Vowen child-process helper', () => {
    expect(
      isExemptPath('/repo/.claude/hooks/vowen/_shared/child-process.mts'),
    ).toBe(true)
    expect(
      isExemptPath('/repo/.claude/hooks/vowen/repo-map-refresh/index.mts'),
    ).toBe(false)
    expect(isExemptPath('/repo/.claude/hooks/vowen/_shared/guard.mts')).toBe(
      false,
    )
  })
})
