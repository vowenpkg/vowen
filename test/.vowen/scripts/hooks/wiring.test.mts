import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DISPATCH_EVENTS,
  INDEX_REL,
  baselineCommand,
  isDispatchCommand,
  isMiseSnapshotCommand,
  miseSnapshotCommand,
  rewriteDispatchCommands,
} from '../../../../.vowen/scripts/hooks/wiring.mts'
import type { DispatchSettings } from '../../../../.vowen/scripts/hooks/wiring.mts'

test('exports expected dispatch events and baseline command format', () => {
  assert.deepEqual(DISPATCH_EVENTS, [
    'PreToolUse',
    'PostToolUse',
    'SessionStart',
    'Stop',
  ])
  assert.equal(INDEX_REL, '.claude/hooks/vowen/index.cjs')
  assert.equal(
    baselineCommand('Stop'),
    'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/vowen/index.cjs Stop',
  )
})

test('recognizes Mise snapshot and baseline dispatch commands per event', () => {
  assert.equal(
    miseSnapshotCommand('PreToolUse'),
    'vowen-hook-snapshot PreToolUse',
  )
  assert.equal(
    isMiseSnapshotCommand('vowen-hook-snapshot PreToolUse', 'PreToolUse'),
    true,
  )
  assert.equal(
    isMiseSnapshotCommand('vowen-hook-snapshot PostToolUse', 'PreToolUse'),
    false,
  )
  assert.equal(
    isDispatchCommand('vowen-hook-snapshot -- PreToolUse', 'PreToolUse'),
    false,
  )
  assert.equal(
    isDispatchCommand(baselineCommand('SessionStart'), 'SessionStart'),
    true,
  )
  assert.equal(
    isDispatchCommand(miseSnapshotCommand('SessionStart'), 'SessionStart'),
    true,
  )
  assert.equal(
    isDispatchCommand(baselineCommand('Stop'), 'SessionStart'),
    false,
  )
})

test('rewriteDispatchCommands rewrites recognized baseline and snapshot commands', () => {
  const settings: DispatchSettings = {
    hooks: {
      PreToolUse: [
        {
          hooks: [
            { type: 'command', command: baselineCommand('PreToolUse') },
            { type: 'command', command: 'vowen-hook-snapshot -- PreToolUse' },
            { type: 'command', command: 'custom-command' },
          ],
        },
      ],
      PostToolUse: [
        {
          hooks: [
            { type: 'command', command: miseSnapshotCommand('PostToolUse') },
          ],
        },
      ],
    },
  }

  assert.equal(rewriteDispatchCommands(settings, miseSnapshotCommand), 1)
  assert.deepEqual(
    settings.hooks!.PreToolUse![0]!.hooks!.map(hook => hook.command),
    [
      'vowen-hook-snapshot PreToolUse',
      'vowen-hook-snapshot -- PreToolUse',
      'custom-command',
    ],
  )

  assert.equal(rewriteDispatchCommands(settings, baselineCommand), 2)
  assert.equal(
    settings.hooks!.PreToolUse![0]!.hooks![0]!.command,
    baselineCommand('PreToolUse'),
  )
  assert.equal(
    settings.hooks!.PostToolUse![0]!.hooks![0]!.command,
    baselineCommand('PostToolUse'),
  )
})

test('rewriteDispatchCommands handles missing hooks, empty matchers, and non-command entries', () => {
  assert.equal(rewriteDispatchCommands({}, miseSnapshotCommand), 0)

  const settings: DispatchSettings = {
    hooks: {
      PreToolUse: [
        {},
        {
          hooks: [
            { type: 'prompt', command: baselineCommand('PreToolUse') },
            { type: 'command' },
            { type: 'command', command: '' },
          ],
        },
      ],
      Stop: [
        {
          hooks: [{ type: 'command', command: baselineCommand('Stop') }],
        },
      ],
    },
  }

  assert.equal(rewriteDispatchCommands(settings, miseSnapshotCommand), 1)
  assert.equal(
    settings.hooks!.PreToolUse![1]!.hooks![0]!.command,
    baselineCommand('PreToolUse'),
  )
  assert.equal(
    settings.hooks!.Stop![0]!.hooks![0]!.command,
    miseSnapshotCommand('Stop'),
  )
})
