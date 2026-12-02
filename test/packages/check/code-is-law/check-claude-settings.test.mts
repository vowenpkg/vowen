import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkClaudeSettings,
  checkClaudeSettingsText,
  runCheckClaudeSettingsCli,
} from '../../../../packages/check/code-is-law/check-claude-settings.mts'

test('checkClaudeSettingsText catches invalid JSON, bypassPermissions, wildcard Bash, and hardcoded secrets', () => {
  assert.deepEqual(
    checkClaudeSettingsText('.claude/settings.json', '{bad').map(v => v.rule),
    ['claude-invalid-json'],
  )
  assert.deepEqual(
    checkClaudeSettingsText('.claude/settings.json', '[]').map(v => v.rule),
    ['claude-invalid-json'],
  )

  const clean = JSON.stringify({
    permissions: {
      defaultMode: 'dontAsk',
      allow: ['Bash(pnpm test)', 'Read'],
    },
    env: {
      API_TOKEN: '${API_TOKEN}',
      NORMAL: 'ok',
    },
  })
  assert.deepEqual(checkClaudeSettingsText('.claude/settings.json', clean), [])
  assert.deepEqual(
    checkClaudeSettingsText(
      '.claude/settings.json',
      JSON.stringify({ env: { API_TOKEN: 123 } }),
    ),
    [],
  )

  const bad = JSON.stringify({
    permissions: {
      defaultMode: 'bypassPermissions',
      allow: ['Bash(*)', 'Bash'],
    },
    env: {
      ANTHROPIC_API_KEY: 'sk-ant-literal',
    },
  })
  assert.deepEqual(
    checkClaudeSettingsText('.claude/settings.json', bad).map(v => v.rule),
    [
      'claude-bypass-permissions',
      'claude-wildcard-bash-allow',
      'claude-wildcard-bash-allow',
      'claude-hardcoded-env-secret',
    ],
  )
})

test('checkClaudeSettings runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-'))
  try {
    assert.equal(runCheckClaudeSettingsCli([], root), 0)

    mkdirSync(path.join(root, '.claude'), { recursive: true })
    writeFileSync(
      path.join(root, '.claude/settings.json'),
      JSON.stringify({ permissions: { defaultMode: 'dontAsk' } }),
    )
    assert.equal(runCheckClaudeSettingsCli([], root), 0)
    assert.equal(runCheckClaudeSettingsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.claude/settings.local.json'),
      JSON.stringify({ permissions: { allow: ['Bash(*)'] } }),
    )
    assert.equal(runCheckClaudeSettingsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-claude-settings.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkClaudeSettings().ok, true)
})
