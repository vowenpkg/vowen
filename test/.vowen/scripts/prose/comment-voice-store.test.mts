import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'
import { closeVowenState } from '../../../../.vowen/scripts/state/db.mts'

const MOCK_KEY = Symbol.for('vowen.test.commentVoiceStoreMocks')

interface StoreMockState {
  execSyncCalls: Array<{ command: string; options: unknown }>
  execSyncImpl: (command: string, options: unknown) => string
  spawnSyncCalls: Array<{
    args: readonly string[]
    command: string
    options: unknown
  }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => { status: number | null; stdout?: string | undefined }
}

const mockState: StoreMockState = {
  execSyncCalls: [],
  execSyncImpl: () => 'fallback@example.com\n',
  spawnSyncCalls: [],
  spawnSyncImpl: () => ({ status: 1, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cvs-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentVoiceStoreMocks')]
          export function spawnSync(command, args, options) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:cvs-node-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentVoiceStoreMocks')]
          export function execSync(command, options) {
            state.execSyncCalls.push({ command, options })
            return state.execSyncImpl(command, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/prose/comment-voice-store.mts',
      )
    ) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:cvs-child-process' }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:cvs-node-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { loadProfile, resolveUserIdentity, saveProfile } =
  await import('../../../../.vowen/scripts/prose/comment-voice-store.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.execSyncCalls = []
  mockState.execSyncImpl = () => 'fallback@example.com\n'
  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = () => ({ status: 1, stdout: '' })
}

test('resolveUserIdentity prefers gh auth status login when present', async () => {
  resetMocks()
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout:
      'github.com\n  ✓ Logged in to github.com account octocat (keyring)\n',
  })
  const identity = await resolveUserIdentity()
  assert.equal(identity, 'octocat')
  assert.equal(mockState.spawnSyncCalls.length, 1)
  assert.equal(mockState.spawnSyncCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnSyncCalls[0]?.args, ['auth', 'status'])
  assert.equal(mockState.execSyncCalls.length, 0)
})

test('resolveUserIdentity falls back to git config user.email when gh status has no login match', async () => {
  resetMocks()
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stdout: 'not logged in output\n',
  })
  mockState.execSyncImpl = () => '  dev@example.com \n'
  const identity = await resolveUserIdentity()
  assert.equal(identity, 'dev@example.com')
  assert.equal(mockState.execSyncCalls.length, 1)
  assert.equal(mockState.execSyncCalls[0]?.command, 'git config user.email')
})

test('resolveUserIdentity returns unknown when gh fails and git config throws', async () => {
  resetMocks()
  mockState.spawnSyncImpl = () => ({ status: 1, stdout: '' })
  mockState.execSyncImpl = () => {
    throw new Error('git failed')
  }
  const identity = await resolveUserIdentity()
  assert.equal(identity, 'unknown')
  assert.equal(mockState.execSyncCalls.length, 1)
})

test('loadProfile resolves explicit file, env var, SQLite state DB, and undefined fallback', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'comment-voice-store-'))
  setPath('socket-state-dir', tmpDir)
  closeVowenState()
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(tmpDir, { recursive: true, force: true })
  })

  const explicitPath = path.join(tmpDir, 'voice.json')
  writeFileSync(
    explicitPath,
    JSON.stringify({
      bannedPhrases: [{ pattern: 'delve', reason: 'cliche' }],
    }),
    'utf8',
  )

  const fromExplicit = await withEnv(
    {
      VOICE_PROFILE_JSON: JSON.stringify({
        bannedPhrases: [{ pattern: 'env-only', reason: 'env' }],
      }),
    },
    () => loadProfile('user-a', { explicitProfilePath: explicitPath }),
  )
  assert.deepEqual(fromExplicit, {
    bannedPhrases: [{ pattern: 'delve', reason: 'cliche' }],
  })

  const fromEnv = await withEnv(
    {
      VOICE_PROFILE_JSON: JSON.stringify({
        bannedPhrases: [{ pattern: 'utilize', reason: 'jargon' }],
      }),
    },
    () => loadProfile('user-a'),
  )
  assert.deepEqual(fromEnv, {
    bannedPhrases: [{ pattern: 'utilize', reason: 'jargon' }],
  })

  await withEnv({ VOICE_PROFILE_JSON: undefined }, async () => {
    assert.equal(await loadProfile('user-a'), undefined)

    saveProfile('user-a', {
      bannedPhrases: [{ pattern: 'synergy', reason: 'buzzword' }],
    })
    assert.deepEqual(await loadProfile('user-a'), {
      bannedPhrases: [{ pattern: 'synergy', reason: 'buzzword' }],
    })

    saveProfile('user-a', {
      bannedPhrases: [{ pattern: 'leverage', reason: 'buzzword' }],
    })
    assert.deepEqual(await loadProfile('user-a'), {
      bannedPhrases: [{ pattern: 'leverage', reason: 'buzzword' }],
    })
  })
})
