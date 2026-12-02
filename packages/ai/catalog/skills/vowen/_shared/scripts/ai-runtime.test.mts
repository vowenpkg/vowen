import { describe, expect, it } from 'vitest'

import {
  buildMigrationAiArgs,
  isMigrationAiOverloaded,
  MIGRATION_AI_PROFILE,
} from './ai-runtime.mts'

describe('migration AI runtime', () => {
  it('uses the verify profile without allowing repository mutations', () => {
    expect(MIGRATION_AI_PROFILE.tools).toContain('Write')
    expect(MIGRATION_AI_PROFILE.tools).toContain('Bash')
    expect(MIGRATION_AI_PROFILE.allow).toContain('Bash(pnpm test:*)')
    expect(MIGRATION_AI_PROFILE.allow).toContain('Bash(git status:*)')
    expect(MIGRATION_AI_PROFILE.allow).not.toContain('Bash(git add:*)')
    expect(MIGRATION_AI_PROFILE.allow).not.toContain('Bash(git commit:*)')
    expect(MIGRATION_AI_PROFILE.disallow).toContain('Agent')
    expect(MIGRATION_AI_PROFILE.permissionMode).toBe('acceptEdits')
  })

  it('builds the Claude invocation from the profile and requested tier', () => {
    const args = buildMigrationAiArgs({
      cwd: '/repo/worktree',
      effort: 'medium',
      model: 'claude-sonnet-4-6',
    })

    expect(args).toContain('--permission-mode')
    expect(args).toContain('acceptEdits')
    expect(args).toContain('--add-dir')
    expect(args).toContain('/repo/worktree')
    expect(args).toContain('--model')
    expect(args).toContain('claude-sonnet-4-6')
    expect(args).toContain('--effort')
    expect(args).toContain('medium')
    expect(args).toContain('Bash(pnpm test:*)')
    expect(args).not.toContain('Bash(git add:*)')
  })

  it('retries only overloaded responses', () => {
    expect(isMigrationAiOverloaded('', 'API Error: 529')).toBe(true)
    expect(isMigrationAiOverloaded('Overloaded', '')).toBe(true)
    expect(isMigrationAiOverloaded('', 'permission denied')).toBe(false)
  })
})
