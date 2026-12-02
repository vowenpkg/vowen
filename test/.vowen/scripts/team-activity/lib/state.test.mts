import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { statePathFor } from '../../../../../.vowen/scripts/paths/team-activity.mts'
import {
  loadState,
  writeState,
} from '../../../../../.vowen/scripts/team-activity/lib/state.mts'

const NOW = '2026-02-01T12:00:00.000Z'

function makeTempConfigPath(t: test.TestContext): {
  dir: string
  configPath: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'team-activity-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { configPath: path.join(dir, 'watch.json'), dir }
}

test('loadState returns fresh state when state file is absent', t => {
  const { configPath } = makeTempConfigPath(t)
  assert.deepEqual(loadState(configPath, NOW), {
    reactions: {},
    scannedAt: NOW,
  })
})

test('loadState reads persisted scannedAt and reactions', t => {
  const { configPath } = makeTempConfigPath(t)
  writeFileSync(
    statePathFor(configPath),
    JSON.stringify({
      reactions: { '12': 3 },
      scannedAt: '2026-01-30T00:00:00.000Z',
    }),
  )

  assert.deepEqual(loadState(configPath, NOW), {
    reactions: { '12': 3 },
    scannedAt: '2026-01-30T00:00:00.000Z',
  })
})

test('loadState defaults missing reactions field to empty object', t => {
  const { configPath } = makeTempConfigPath(t)
  writeFileSync(
    statePathFor(configPath),
    JSON.stringify({ scannedAt: '2026-01-30T00:00:00.000Z' }),
  )

  assert.deepEqual(loadState(configPath, NOW), {
    reactions: {},
    scannedAt: '2026-01-30T00:00:00.000Z',
  })
})

test('loadState falls back to fresh state on torn, null, non-object, or incomplete files', t => {
  const { configPath } = makeTempConfigPath(t)
  const statePath = statePathFor(configPath)

  for (const raw of [
    '{torn json',
    'null',
    '"hello"',
    '{"reactions":{"1":2}}',
  ]) {
    writeFileSync(statePath, raw)
    assert.deepEqual(loadState(configPath, NOW), {
      reactions: {},
      scannedAt: NOW,
    })
  }
})

test('writeState creates parent directory and persists formatted JSON', t => {
  const { dir } = makeTempConfigPath(t)
  const nestedConfig = path.join(dir, 'nested', 'team', 'watch.json')
  const state = {
    reactions: { '99': 5 },
    scannedAt: NOW,
  }

  writeState(nestedConfig, state)

  const statePath = statePathFor(nestedConfig)
  assert.equal(existsSync(statePath), true)
  assert.equal(
    readFileSync(statePath, 'utf8'),
    JSON.stringify(state, undefined, 1),
  )
  assert.deepEqual(loadState(nestedConfig, 'unused'), state)
})

test('writeState writes through a read-only mirror lock and preserves mode', t => {
  const { configPath } = makeTempConfigPath(t)
  const statePath = statePathFor(configPath)
  writeFileSync(statePath, JSON.stringify({ reactions: {}, scannedAt: 'old' }))
  chmodSync(statePath, 0o444)

  const next = { reactions: { '7': 2 }, scannedAt: NOW }
  writeState(configPath, next)

  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), next)
  assert.equal(statSync(statePath).mode & 0o777, 0o444)
})
