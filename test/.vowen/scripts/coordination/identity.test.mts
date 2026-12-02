import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import {
  isCoordinationHarness,
  parseExplicitCoordinationSession,
  readCoordinationIdentity,
  resolveCoordinationIdentity,
} from '../../../../.vowen/scripts/coordination/identity.mts'
import type { ExplicitSessionContext } from '../../../../.vowen/scripts/coordination/identity.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

function expectedActorId(harness: string, sessionId: string): string {
  return crypto
    .createHash('sha256')
    .update(`${harness}\0${sessionId}`)
    .digest('hex')
    .slice(0, 16)
}

test('isCoordinationHarness validates supported harness names', () => {
  assert.equal(isCoordinationHarness('claude'), true)
  assert.equal(isCoordinationHarness('codex'), true)
  assert.equal(isCoordinationHarness('opencode'), true)
  assert.equal(isCoordinationHarness('gemini'), false)
  assert.equal(isCoordinationHarness(''), false)
  assert.equal(isCoordinationHarness(undefined), false)
  assert.equal(isCoordinationHarness(null), false)
  assert.equal(isCoordinationHarness(42), false)
})

test('parseExplicitCoordinationSession handles missing, valid, and invalid flags', () => {
  assert.deepEqual(parseExplicitCoordinationSession([]), { identity: {} })
  assert.deepEqual(
    parseExplicitCoordinationSession([
      '--note',
      '--harness',
      '--text',
      'hello',
      '--to',
      '--session',
    ]),
    { identity: {} },
  )

  assert.deepEqual(
    parseExplicitCoordinationSession([
      '--harness',
      'codex',
      '--session',
      'sess-123',
    ]),
    {
      identity: {
        harness: 'codex',
        sessionId: 'sess-123',
      },
    },
  )

  assert.deepEqual(parseExplicitCoordinationSession(['--harness']), {
    error: 'Invalid --harness value.',
  })
  assert.deepEqual(parseExplicitCoordinationSession(['--harness', '-bad']), {
    error: 'Invalid --harness value.',
  })
  assert.deepEqual(
    parseExplicitCoordinationSession([
      '--harness',
      'codex',
      '--harness',
      'claude',
    ]),
    { error: 'Invalid --harness value.' },
  )

  assert.deepEqual(parseExplicitCoordinationSession(['--session']), {
    error: 'Invalid --session value.',
  })
  assert.deepEqual(parseExplicitCoordinationSession(['--session', '--other']), {
    error: 'Invalid --session value.',
  })
  assert.deepEqual(
    parseExplicitCoordinationSession(['--session', 's1', '--session', 's2']),
    { error: 'Invalid --session value.' },
  )

  assert.deepEqual(parseExplicitCoordinationSession(['--harness', 'claude']), {
    error:
      'Invalid explicit session identity. Fix: pass --harness <claude|codex|opencode> --session <id>.',
  })
  assert.deepEqual(parseExplicitCoordinationSession(['--session', 's1']), {
    error:
      'Invalid explicit session identity. Fix: pass --harness <claude|codex|opencode> --session <id>.',
  })
  assert.deepEqual(
    parseExplicitCoordinationSession([
      '--harness',
      'unknown',
      '--session',
      's1',
    ]),
    {
      error:
        'Invalid explicit session identity. Fix: pass --harness <claude|codex|opencode> --session <id>.',
    },
  )
  assert.deepEqual(
    parseExplicitCoordinationSession([
      '--harness',
      'opencode',
      '--session',
      '   ',
    ]),
    {
      error:
        'Invalid explicit session identity. Fix: pass --harness <claude|codex|opencode> --session <id>.',
    },
  )
})

test('resolveCoordinationIdentity resolves from environment and explicit overrides', () => {
  assert.equal(resolveCoordinationIdentity({}), undefined)

  // Invalid explicit inputs
  assert.equal(
    resolveCoordinationIdentity(
      { CLAUDE_CODE_SESSION_ID: 'claude-1' },
      null as unknown as ExplicitSessionContext,
    ),
    undefined,
  )
  assert.equal(
    resolveCoordinationIdentity(
      { CLAUDE_CODE_SESSION_ID: 'claude-1' },
      'invalid' as unknown as ExplicitSessionContext,
    ),
    undefined,
  )
  assert.equal(
    resolveCoordinationIdentity(
      { CLAUDE_CODE_SESSION_ID: 'claude-1' },
      { harness: 'unknown' as 'claude', sessionId: 's1' },
    ),
    undefined,
  )
  assert.equal(
    resolveCoordinationIdentity(
      { CLAUDE_CODE_SESSION_ID: 'claude-1' },
      { harness: 'claude', sessionId: 123 as unknown as string },
    ),
    undefined,
  )

  // Single candidate from environment (including trimmed and fallback variables)
  assert.deepEqual(
    resolveCoordinationIdentity({
      CLAUDE_CODE_SESSION_ID: '  claude-abc  ',
    }),
    {
      actorId: expectedActorId('claude', 'claude-abc'),
      harness: 'claude',
      label: 'claude session',
    },
  )
  assert.deepEqual(
    resolveCoordinationIdentity({
      CODEX_SESSION_ID: '   ',
      CODEX_THREAD_ID: 'thread-xyz',
    }),
    {
      actorId: expectedActorId('codex', 'thread-xyz'),
      harness: 'codex',
      label: 'codex session',
    },
  )
  assert.deepEqual(
    resolveCoordinationIdentity({
      OPENCODE_SESSION_ID: 'open-1',
    }),
    {
      actorId: expectedActorId('opencode', 'open-1'),
      harness: 'opencode',
      label: 'opencode session',
    },
  )

  // Ambiguous multiple candidates without explicit harness
  assert.equal(
    resolveCoordinationIdentity({
      CLAUDE_CODE_SESSION_ID: 'c1',
      CODEX_SESSION_ID: 'c2',
    }),
    undefined,
  )

  // Explicit sessionId without explicit harness is rejected
  assert.equal(
    resolveCoordinationIdentity(
      { CLAUDE_CODE_SESSION_ID: 'c1' },
      { sessionId: 'override-id' },
    ),
    undefined,
  )

  // Explicit harness selects matching env candidate
  assert.deepEqual(
    resolveCoordinationIdentity(
      {
        CLAUDE_CODE_SESSION_ID: 'c1',
        CODEX_SESSION_ID: 'c2',
      },
      { harness: 'codex' },
    ),
    {
      actorId: expectedActorId('codex', 'c2'),
      harness: 'codex',
      label: 'codex session',
    },
  )

  // Explicit harness without matching env candidate or explicit sessionId
  assert.equal(
    resolveCoordinationIdentity(
      { CLAUDE_CODE_SESSION_ID: 'c1' },
      { harness: 'opencode' },
    ),
    undefined,
  )

  // Explicit harness and explicit sessionId override ambiguous env
  assert.deepEqual(
    resolveCoordinationIdentity(
      {
        CLAUDE_CODE_SESSION_ID: 'c1',
        CODEX_SESSION_ID: 'c2',
      },
      { harness: 'opencode', sessionId: '  explicit-oc  ' },
    ),
    {
      actorId: expectedActorId('opencode', 'explicit-oc'),
      harness: 'opencode',
      label: 'opencode session',
    },
  )

  // Explicit harness with whitespace-only sessionId and no matching env
  assert.equal(
    resolveCoordinationIdentity({}, { harness: 'codex', sessionId: '   ' }),
    undefined,
  )
})

test('readCoordinationIdentity reads session variables via env rewire', () => {
  const fromEnv = withEnvSync(
    {
      CLAUDE_CODE_SESSION_ID: undefined,
      CODEX_SESSION_ID: 'codex-env-1',
      CODEX_THREAD_ID: undefined,
      OPENCODE_SESSION_ID: undefined,
    },
    () => readCoordinationIdentity(),
  )
  assert.deepEqual(fromEnv, {
    actorId: expectedActorId('codex', 'codex-env-1'),
    harness: 'codex',
    label: 'codex session',
  })

  const empty = withEnvSync(
    {
      CLAUDE_CODE_SESSION_ID: undefined,
      CODEX_SESSION_ID: undefined,
      CODEX_THREAD_ID: undefined,
      OPENCODE_SESSION_ID: undefined,
    },
    () => readCoordinationIdentity(),
  )
  assert.equal(empty, undefined)

  const explicit = withEnvSync(
    {
      CLAUDE_CODE_SESSION_ID: undefined,
      CODEX_SESSION_ID: undefined,
      CODEX_THREAD_ID: undefined,
      OPENCODE_SESSION_ID: undefined,
    },
    () =>
      readCoordinationIdentity({
        harness: 'claude',
        sessionId: 'explicit-claude-1',
      }),
  )
  assert.deepEqual(explicit, {
    actorId: expectedActorId('claude', 'explicit-claude-1'),
    harness: 'claude',
    label: 'claude session',
  })
})
