import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  AgentSpawnResult,
  AiAgentName,
  AiEffort,
  DiscoveredAgents,
  PermissionMode,
  SpawnAiAgentOptions,
  WorktreeCleanup,
} from '../../../../.vowen/scripts/ai/types.mts'

describe('ai/types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod = await import('../../../../.vowen/scripts/ai/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('supports valid AI agent contract shapes', () => {
    const agents: readonly AiAgentName[] = [
      'claude',
      'codex',
      'gemini',
      'opencode',
    ]
    const modes: readonly PermissionMode[] = ['acceptEdits', 'dontAsk', 'plan']
    const efforts: readonly AiEffort[] = [
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]
    const cleanups: readonly WorktreeCleanup[] = ['always', 'never', 'on-empty']

    const options: SpawnAiAgentOptions = {
      agent: agents[0],
      allow: ['Bash(git status)'],
      addDirs: ['/tmp/extra'],
      cwd: '/tmp/repo',
      disallow: ['Write'],
      effort: efforts[2],
      env: { NODE_ENV: 'test' },
      extraArgs: ['--verbose'],
      model: 'claude-sonnet',
      permissionMode: modes[1],
      prompt: 'Inspect repository state',
      timeoutMs: 30_000,
      tools: ['Read', 'Grep'],
    }

    const result: AgentSpawnResult = {
      attempts: 1,
      durationMs: 125,
      exitCode: 0,
      overloaded: false,
      stderr: '',
      stdout: '{"ok":true}',
      unavailable: false,
    }

    const discovered: DiscoveredAgents = {
      claude: '/usr/local/bin/claude',
      codex: '/usr/local/bin/codex',
    }

    assert.equal(agents.length, 4)
    assert.equal(modes.length, 3)
    assert.equal(efforts.length, 5)
    assert.equal(cleanups.length, 3)
    assert.equal(options.agent, 'claude')
    assert.equal(options.permissionMode, 'dontAsk')
    assert.equal(result.exitCode, 0)
    assert.equal(discovered.claude, '/usr/local/bin/claude')
  })
})
