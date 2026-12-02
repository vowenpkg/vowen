import { describe, expect, it } from 'vitest'

import {
  AI_PROFILE,
  AI_TIER,
  buildArgs,
  safeDeleteTempDirectory,
} from './runtime.mts'

describe('ai-lint-fix runtime', () => {
  it('keeps tier effort and model pairs aligned', () => {
    expect(AI_TIER.haiku).toEqual({
      effort: 'low',
      model: 'claude-haiku-4-5',
    })
    expect(AI_TIER.sonnet).toEqual({
      effort: 'medium',
      model: 'claude-sonnet-4-6',
    })
    expect(AI_TIER.opus).toEqual({
      effort: 'high',
      model: 'claude-opus-4-8',
    })
  })

  it('builds a Claude edit-only profile with pinned model and effort', () => {
    const args = buildArgs('claude', {
      ...AI_PROFILE.edit,
      cwd: '/repo',
      effort: 'low',
      model: AI_TIER.haiku.model,
      prompt: 'Fix findings',
    })

    expect(args).toContain('--permission-mode')
    expect(args).toContain(AI_PROFILE.edit.permissionMode)
    expect(args).toContain('--effort')
    expect(args).toContain('low')
    expect(args).toContain('Write')
    expect(args).toContain('--disallowedTools')
  })

  it('refuses cleanup for paths outside its owned temp directory', async () => {
    await expect(safeDeleteTempDirectory('/repo')).rejects.toThrow()
  })
})
