import { afterEach, describe, expect, it, vi } from 'vitest'

import type * as SpawnModule from '../../../../../../../../.vowen/scripts/ai/spawn.mts'

const discoverMock = vi.fn()
const spawnMock = vi.fn()

vi.mock('../../../../../../../../.vowen/scripts/ai/discover.mts', () => ({
  discoverAiAgents: (...args: unknown[]) => discoverMock(...args),
}))

vi.mock(
  '../../../../../../../../.vowen/scripts/ai/spawn.mts',
  async importOriginal => {
    const actual = await importOriginal<typeof SpawnModule>()
    return {
      ...actual,
      spawnAiAgent: (...args: unknown[]) => spawnMock(...args),
    }
  },
)

import {
  buildMigrationAiArgs,
  discoverMigrationAiAgents,
  isMigrationAiOverloaded,
  MIGRATION_AI_PROFILE,
  migrationRungs,
  spawnMigrationAiAgent,
} from '../../../../../../../../packages/ai/catalog/skills/vowen/shared/scripts/ai-runtime.mts'
import {
  migrationAttemptTier,
  parseArgs,
} from '../../../../../../../../packages/ai/catalog/skills/vowen/migrating-rule-packs/lib/run-migration.mts'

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

  it('builds Claude, codex, and opencode invocations via canonical spawn.mts', () => {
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

    expect(
      buildMigrationAiArgs({
        agent: 'opencode',
        cwd: '/repo/worktree',
        effort: 'low',
        model: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
      }),
    ).toEqual([
      'run',
      '--model',
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    ])

    expect(
      buildMigrationAiArgs({
        agent: 'codex',
        cwd: '/repo/worktree',
        effort: 'low',
        model: 'gpt-6-luna',
      }),
    ).toEqual([
      '--sandbox',
      'workspace-write',
      '--ask-for-approval',
      'never',
      'exec',
      '--model',
      'gpt-6-luna',
      '-c',
      'model_reasoning_effort=low',
      '--ephemeral',
      '-',
    ])
  })

  it('selects direct Claude first and single fallback CLI on Claude-less machines', () => {
    const rungs = migrationRungs({
      claude: '/usr/bin/claude',
      codex: '/usr/bin/codex',
      opencode: '/usr/bin/opencode',
    })
    expect(rungs).toEqual([
      {
        agent: 'claude',
        effort: 'low',
        model: 'claude-haiku-4-5',
      },
    ])

    expect(
      migrationRungs(
        { claude: '/usr/bin/claude', opencode: '/usr/bin/opencode' },
        'claude-sonnet-4-6',
        'medium',
      ),
    ).toEqual([
      {
        agent: 'claude',
        effort: 'medium',
        model: 'claude-sonnet-4-6',
      },
    ])
  })

  it('starts migration attempt 1 on floor (haiku/low) and escalates retries to sonnet', () => {
    expect(
      migrationAttemptTier(1, {
        effort: 'low',
        explicitTierPin: false,
        model: 'claude-haiku-4-5',
      }),
    ).toEqual({
      effort: 'low',
      model: 'claude-haiku-4-5',
    })

    expect(
      migrationAttemptTier(2, {
        effort: 'low',
        explicitTierPin: false,
        model: 'claude-haiku-4-5',
      }),
    ).toEqual({
      effort: 'medium',
      model: 'claude-sonnet-4-6',
    })

    expect(
      migrationAttemptTier(1, {
        effort: 'high',
        explicitTierPin: true,
        model: 'claude-opus-4-8',
      }),
    ).toEqual({
      effort: 'high',
      model: 'claude-opus-4-8',
    })
  })

  afterEach(() => {
    discoverMock.mockReset()
    spawnMock.mockReset()
  })

  it('retries only overloaded responses', () => {
    expect(isMigrationAiOverloaded('', 'API Error: 529')).toBe(true)
    expect(isMigrationAiOverloaded('Overloaded', '')).toBe(true)
    expect(isMigrationAiOverloaded('', 'permission denied')).toBe(false)
  })

  it('spawns Claude Haiku directly without walking sequential cloud rungs', async () => {
    discoverMock.mockResolvedValue({
      claude: '/usr/bin/claude',
      opencode: '/usr/bin/opencode',
    })
    spawnMock.mockResolvedValueOnce({
      exitCode: 0,
      overloaded: false,
      stderr: '',
      stdout: 'migrated ok',
      unavailable: false,
    })

    const res = await spawnMigrationAiAgent({
      cwd: '/repo',
      effort: 'low',
      model: 'claude-haiku-4-5',
      prompt: 'migrate',
      timeoutMs: 1000,
    })

    expect(res).toEqual({ exitCode: 0, stderr: '', stdout: 'migrated ok' })
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnMock.mock.calls[0]?.[0]).toMatchObject({
      agent: 'claude',
      effort: 'low',
      model: 'claude-haiku-4-5',
    })
  })

  it('handles explicit agent pin, missing CLIs, non-zero Claude failure, and thrown errors', async () => {
    spawnMock.mockRejectedValueOnce(new Error('spawn exploded'))
    const pinned = await spawnMigrationAiAgent({
      agent: 'codex',
      cwd: '/repo',
      effort: 'low',
      model: 'gpt-6-luna',
      prompt: 'migrate',
      timeoutMs: 1000,
    })
    expect(pinned).toEqual({
      exitCode: 1,
      stderr: 'spawn exploded',
      stdout: '',
    })

    discoverMock.mockResolvedValueOnce({})
    const empty = await spawnMigrationAiAgent({
      cwd: '/repo',
      effort: 'low',
      model: 'claude-haiku-4-5',
      prompt: 'migrate',
      timeoutMs: 1000,
    })
    expect(empty.exitCode).toBe(1)
    expect(empty.stderr).toContain('No AI agent CLI found')

    discoverMock.mockResolvedValueOnce({ claude: '/usr/bin/claude' })
    spawnMock.mockResolvedValueOnce({
      exitCode: 2,
      overloaded: false,
      stderr: 'hard failure',
      stdout: '',
      unavailable: false,
    })
    const failed = await spawnMigrationAiAgent({
      cwd: '/repo',
      effort: 'low',
      model: 'claude-haiku-4-5',
      prompt: 'migrate',
      timeoutMs: 1000,
    })
    expect(failed).toEqual({ exitCode: 2, stderr: 'hard failure', stdout: '' })

    discoverMock.mockResolvedValueOnce({ claude: '/usr/bin/claude' })
    expect(await discoverMigrationAiAgents()).toEqual({
      claude: '/usr/bin/claude',
    })
  })

  it('retries overloaded responses and formats non-Error throws and exhausted rungs', async () => {
    vi.useFakeTimers()
    try {
      discoverMock.mockResolvedValueOnce({ codex: '/usr/bin/codex' })
      spawnMock
        .mockResolvedValueOnce({
          exitCode: 1,
          overloaded: true,
          stderr: 'API Error: 529',
          stdout: '',
          unavailable: false,
        })
        .mockResolvedValueOnce({
          exitCode: 1,
          overloaded: false,
          stderr: 'still failing',
          stdout: '',
          unavailable: true,
        })

      const promise = spawnMigrationAiAgent({
        cwd: '/repo',
        effort: 'low',
        model: 'claude-haiku-4-5',
        prompt: 'migrate',
        timeoutMs: 1000,
      })
      await vi.advanceTimersByTimeAsync(5000)
      const exhausted = await promise
      expect(exhausted).toEqual({
        exitCode: 1,
        stderr: 'still failing',
        stdout: '',
      })

      spawnMock.mockRejectedValueOnce(undefined)
      const undefErr = await spawnMigrationAiAgent({
        agent: 'claude',
        cwd: '/repo',
        effort: 'low',
        model: 'claude-haiku-4-5',
        prompt: 'migrate',
        timeoutMs: 1000,
      })
      expect(undefErr.stderr).toBe('Unknown error')

      spawnMock.mockRejectedValueOnce('raw string failure')
      const strErr = await spawnMigrationAiAgent({
        agent: 'claude',
        cwd: '/repo',
        effort: 'low',
        model: 'claude-haiku-4-5',
        prompt: 'migrate',
        timeoutMs: 1000,
      })
      expect(strErr.stderr).toBe('raw string failure')
    } finally {
      vi.useRealTimers()
    }
  })

  it('picks a single fallback CLI on gate retry when claude is absent', () => {
    expect(
      migrationRungs(
        { codex: '/usr/bin/codex', opencode: '/usr/bin/opencode' },
        'claude-sonnet-4-6',
        'medium',
      ),
    ).toEqual([
      {
        agent: 'codex',
        effort: 'low',
        model: 'gpt-6-luna',
      },
    ])
    expect(
      migrationRungs(
        { opencode: '/usr/bin/opencode' },
        'claude-sonnet-4-6',
        'medium',
      ),
    ).toEqual([
      {
        agent: 'opencode',
        effort: 'low',
        model: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
      },
    ])
  })

  it('parseArgs in run-migration defaults to floor model/effort and tracks explicitTierPin', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const rulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vowen-mig-rules-'))
    try {
      const defaultParsed = parseArgs([
        '--name',
        'demo',
        '--rules',
        rulesDir,
        '--survey',
        'foo',
      ])
      expect(defaultParsed.model).toBe('claude-haiku-4-5')
      expect(defaultParsed.effort).toBe('low')
      expect(defaultParsed.explicitTierPin).toBe(false)
      expect(migrationAttemptTier(1, defaultParsed)).toEqual({
        effort: 'low',
        model: 'claude-haiku-4-5',
      })
      expect(migrationAttemptTier(2, defaultParsed)).toEqual({
        effort: 'medium',
        model: 'claude-sonnet-4-6',
      })

      const pinned = parseArgs([
        '--name',
        'demo',
        '--rules',
        rulesDir,
        '--survey',
        'foo',
        '--model',
        'claude-opus-4-8',
        '--effort',
        'high',
      ])
      expect(pinned.explicitTierPin).toBe(true)
      expect(migrationAttemptTier(1, pinned)).toEqual({
        effort: 'high',
        model: 'claude-opus-4-8',
      })
    } finally {
      fs.rmSync(rulesDir, { force: true, recursive: true })
    }
  })
})
