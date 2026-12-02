import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  acknowledgeCoordinationMessageResult,
  getCoordinationInbox,
  readCoordinationMessageResult,
  sendCoordinationMessage,
} from '../../../../../.vowen/scripts/coordination/mailbox/messages.mts'
import {
  inboxDirectory,
  MAILBOX_TTL_MS,
  mailboxRoot,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGE_FILES_PER_INBOX,
  messagePath,
  observeCoordinationSession,
} from '../../../../../.vowen/scripts/coordination/mailbox.mts'
import type {
  MailboxContext,
  StoredMessage,
} from '../../../../../.vowen/scripts/coordination/mailbox.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'
import {
  addClaims,
  claimStoreRoot,
  mutateClaimStore,
} from '../../../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'

const ACTOR_A = '0123456789abcdef'
const ACTOR_B = 'fedcba9876543210'
const ACTOR_C = '1111222233334444'
const MESSAGE_ID_1 = '11111111-2222-4333-8444-555555555555'
const MESSAGE_ID_2 = '22222222-2222-4333-8444-555555555555'

function createSandbox(t: test.TestContext): {
  readonly protectedPaths: string[]
  readonly recipient: MailboxContext
  readonly repoRoot: string
  readonly root: string
  readonly sender: MailboxContext
  readonly tempDir: string
} {
  const tempDir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-mailbox-messages-test-')),
  )
  const vowenHome = path.join(tempDir, 'vowen-home')
  const repoRoot = path.join(vowenHome, 'repo')
  mkdirSync(repoRoot, { recursive: true })
  setPath('socket-user-dir', vowenHome)
  clearPath('socket-tool-cache-dir')

  const protectedPaths: string[] = []
  t.after(() => {
    for (let i = protectedPaths.length - 1; i >= 0; i -= 1) {
      try {
        chmodSync(protectedPaths[i]!, 0o700)
      } catch {
        // Ignore cleanup failures for already-removed paths.
      }
    }
    clearPath('socket-user-dir')
    clearPath('socket-tool-cache-dir')
    rmSync(tempDir, { recursive: true, force: true })
  })

  const sender: MailboxContext = {
    actorId: ACTOR_A,
    harness: 'codex',
    repoRoot,
  }
  const recipient: MailboxContext = {
    actorId: ACTOR_B,
    harness: 'claude',
    repoRoot,
  }
  return {
    protectedPaths,
    recipient,
    repoRoot,
    root: mailboxRoot(sender),
    sender,
    tempDir,
  }
}

function writeRawMessage(
  root: string,
  actorId: string,
  id: string,
  payload: unknown,
): string {
  const dir = inboxDirectory(root, actorId)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = messagePath(root, actorId, id)
  writeFileSync(file, JSON.stringify(payload), { mode: 0o600 })
  return file
}

function makeMessage(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return {
    createdAt: 1_700_000_000_000,
    expiresAt: 1_700_000_000_000 + MAILBOX_TTL_MS,
    fromActorId: ACTOR_A,
    fromHarness: 'codex',
    id: MESSAGE_ID_1,
    status: 'pending',
    text: 'hello',
    toActorId: ACTOR_B,
    ...overrides,
  }
}

test('sendCoordinationMessage validates inputs, secrets, and recipient visibility', t => {
  const { recipient, repoRoot, sender } = createSandbox(t)
  const now = Date.now() - 1000

  assert.throws(
    () => sendCoordinationMessage(sender, ACTOR_B, '   \n\t  ', { now }),
    /Message must contain 1 to 4096 UTF-8 bytes\./,
  )
  assert.throws(
    () =>
      sendCoordinationMessage(
        sender,
        ACTOR_B,
        'a'.repeat(MAX_MESSAGE_BYTES + 1),
        {
          now,
        },
      ),
    /Message must contain 1 to 4096 UTF-8 bytes\./,
  )

  const secretSamples = [
    'token ghp_1234567890abcdefghij1234',
    'pat github_pat_1234567890abcdefghij12',
    'npm npm_1234567890abcdefghijklmnopqrstuv',
    'aws AKIAIOSFODNN7EXAMPLE',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'api_key: supersecretvalue',
  ]
  for (const sample of secretSamples) {
    assert.throws(
      () => sendCoordinationMessage(sender, ACTOR_B, sample, { now }),
      /Message looks like it contains credential material\. Remove it before sending\./,
    )
  }

  assert.throws(
    () => sendCoordinationMessage(sender, ACTOR_B, 'Hello peer', { now }),
    /Recipient is unknown\. Ask them to use agent_inbox or claim a path first\./,
  )

  // Claims held by a different actor do not make ACTOR_B known.
  mutateClaimStore(claimStoreRoot(repoRoot), actors => {
    actors.set(
      ACTOR_C,
      addClaims(undefined, {
        actorId: ACTOR_C,
        harness: 'codex',
        now,
        paths: [path.join(repoRoot, 'src', 'other.ts')],
      }),
    )
  })
  assert.throws(
    () => sendCoordinationMessage(sender, ACTOR_B, 'Still unknown', { now }),
    /Recipient is unknown\. Ask them to use agent_inbox or claim a path first\./,
  )

  // Known via an active session path claim even before observing mailbox session.
  mutateClaimStore(claimStoreRoot(repoRoot), actors => {
    actors.set(
      ACTOR_B,
      addClaims(undefined, {
        actorId: ACTOR_B,
        harness: 'claude',
        now,
        paths: [path.join(repoRoot, 'src', 'file.ts')],
      }),
    )
  })
  const sentViaClaim = sendCoordinationMessage(
    sender,
    ACTOR_B,
    '  Trimmed body  ',
    { now },
  )
  assert.match(sentViaClaim.id, /^[0-9a-f-]{36}$/)
  assert.equal(sentViaClaim.recipientPresence, 'unknown')

  // Known via observed session with default options.
  observeCoordinationSession(recipient)
  const sentDefaultNow = sendCoordinationMessage(
    sender,
    ACTOR_B,
    'Default now body',
  )
  assert.equal(sentDefaultNow.recipientPresence, 'recently seen')
})

test('sendCoordinationMessage prunes expired and acknowledged messages and enforces inbox cap', t => {
  const { recipient, root, sender } = createSandbox(t)
  const now = 1_700_000_000_000
  observeCoordinationSession(recipient, { now })

  // Non-json files are ignored during pruning.
  const dir = inboxDirectory(root, ACTOR_B)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(dir, 'notes.txt'), 'ignore', { mode: 0o600 })

  // Acknowledged and expired messages get pruned on send.
  const ackFile = writeRawMessage(
    root,
    ACTOR_B,
    MESSAGE_ID_1,
    makeMessage({ id: MESSAGE_ID_1, status: 'acknowledged' }),
  )
  const expiredFile = writeRawMessage(
    root,
    ACTOR_B,
    MESSAGE_ID_2,
    makeMessage({
      id: MESSAGE_ID_2,
      createdAt: now - MAILBOX_TTL_MS - 10,
      expiresAt: now - 1,
    }),
  )

  const sent = sendCoordinationMessage(sender, ACTOR_B, 'Keep me', { now })
  assert.equal(readdirSync(dir).includes(path.basename(ackFile)), false)
  assert.equal(readdirSync(dir).includes(path.basename(expiredFile)), false)
  assert.equal(readdirSync(dir).includes(`${sent.id}.json`), true)

  // Fill inbox to MAX_MESSAGE_FILES_PER_INBOX with active messages.
  for (let i = 1; i < MAX_MESSAGE_FILES_PER_INBOX; i += 1) {
    const suffix = i.toString(16).padStart(12, '0')
    const id = `33333333-3333-4333-8333-${suffix}`
    writeRawMessage(root, ACTOR_B, id, makeMessage({ id, createdAt: now + i }))
  }
  assert.throws(
    () => sendCoordinationMessage(sender, ACTOR_B, 'Overflow', { now }),
    /Recipient inbox is full\. Remove or acknowledge old messages first\./,
  )
})

test('pruneInbox rejects invalid message filenames and corrupt or mismatched records', t => {
  const { recipient, root, sender } = createSandbox(t)
  const now = 1_700_000_000_000
  observeCoordinationSession(recipient, { now })
  const dir = inboxDirectory(root, ACTOR_B)
  mkdirSync(dir, { recursive: true, mode: 0o700 })

  const badNameFile = path.join(dir, 'not-a-uuid.json')
  writeFileSync(badNameFile, '{}', { mode: 0o600 })
  assert.throws(
    () => sendCoordinationMessage(sender, ACTOR_B, 'hi', { now }),
    /Mailbox contains an invalid message filename\./,
  )
  rmSync(badNameFile)

  // Mismatched toActorId inside a valid UUID file.
  writeRawMessage(
    root,
    ACTOR_B,
    MESSAGE_ID_1,
    makeMessage({ id: MESSAGE_ID_1, toActorId: ACTOR_C }),
  )
  assert.throws(
    () => sendCoordinationMessage(sender, ACTOR_B, 'hi', { now }),
    /Mailbox contains an invalid message record\./,
  )
})

test('getCoordinationInbox lists valid entries, skips falsy rows, and enforces limits and validity', t => {
  const { recipient, root, sender } = createSandbox(t)
  const now = Date.now() - 1000
  observeCoordinationSession(recipient, { now })
  observeCoordinationSession(sender, { now })

  // Non-UUID json files are ignored by getCoordinationInbox.
  const dir = inboxDirectory(root, ACTOR_B)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(dir, 'ignore-me.json'), '{}', { mode: 0o600 })

  writeRawMessage(
    root,
    ACTOR_B,
    MESSAGE_ID_2,
    makeMessage({
      id: MESSAGE_ID_2,
      createdAt: now + 10,
      expiresAt: now + MAILBOX_TTL_MS,
      status: 'read',
    }),
  )
  writeRawMessage(
    root,
    ACTOR_B,
    MESSAGE_ID_1,
    makeMessage({
      id: MESSAGE_ID_1,
      createdAt: now - MAILBOX_TTL_MS - 1,
      expiresAt: now,
      status: 'pending',
    }),
  )

  const inbox = getCoordinationInbox(recipient, { now })
  assert.equal(inbox.actorId, ACTOR_B)
  assert.equal(inbox.harness, 'claude')
  assert.equal(inbox.sessions.length, 2)
  assert.deepEqual(inbox.messages, [
    {
      id: MESSAGE_ID_1,
      fromActorId: ACTOR_A,
      fromHarness: 'codex',
      createdAt: now - MAILBOX_TTL_MS - 1,
      status: 'expired',
    },
    {
      id: MESSAGE_ID_2,
      fromActorId: ACTOR_A,
      fromHarness: 'codex',
      createdAt: now + 10,
      status: 'read',
    },
  ])

  // Default options path.
  assert.equal(getCoordinationInbox(recipient).messages.length, 2)

  // Falsy JSON payload (null) is skipped cleanly.
  writeRawMessage(root, ACTOR_B, MESSAGE_ID_1, null)
  assert.equal(getCoordinationInbox(recipient, { now }).messages.length, 1)

  // Non-object truthy payload fails validStoredMessage.
  writeRawMessage(root, ACTOR_B, MESSAGE_ID_1, 'primitive')
  assert.throws(
    () => getCoordinationInbox(recipient, { now }),
    /Mailbox contains an invalid message record\./,
  )

  // Invalid record fields fail validation.
  const invalidPayloads: unknown[] = [
    { bad: true },
    { ...makeMessage({ id: MESSAGE_ID_1 }), status: 'invalid' },
    { ...makeMessage({ id: MESSAGE_ID_1 }), status: undefined },
    { ...makeMessage({ id: MESSAGE_ID_1 }), createdAt: 1.5 },
    { ...makeMessage({ id: MESSAGE_ID_1 }), expiresAt: Number.NaN },
    { ...makeMessage({ id: MESSAGE_ID_1 }), toActorId: ACTOR_C },
  ]
  for (const payload of invalidPayloads) {
    writeRawMessage(root, ACTOR_B, MESSAGE_ID_1, payload)
    assert.throws(
      () => getCoordinationInbox(recipient, { now }),
      /Mailbox contains an invalid message record\./,
    )
  }

  // Exceeding MAX_MESSAGE_FILES_PER_INBOX fails.
  writeRawMessage(
    root,
    ACTOR_B,
    MESSAGE_ID_1,
    makeMessage({ id: MESSAGE_ID_1 }),
  )
  for (let i = 0; i < MAX_MESSAGE_FILES_PER_INBOX; i += 1) {
    const suffix = i.toString(16).padStart(12, '0')
    const id = `44444444-4444-4444-8444-${suffix}`
    writeRawMessage(root, ACTOR_B, id, makeMessage({ id }))
  }
  assert.throws(
    () => getCoordinationInbox(recipient, { now }),
    /Recipient inbox exceeds the supported message limit\./,
  )
})

test('readCoordinationMessageResult and acknowledgeCoordinationMessageResult handle lifecycle and errors', t => {
  const { recipient, root, sender } = createSandbox(t)
  const now = Date.now() - 1000
  observeCoordinationSession(recipient, { now })

  // Missing message.
  assert.throws(
    () => readCoordinationMessageResult(recipient, MESSAGE_ID_1, { now }),
    /Message was not found for this session\./,
  )
  assert.throws(
    () =>
      acknowledgeCoordinationMessageResult(recipient, MESSAGE_ID_1, { now }),
    /Message was not found for this session\./,
  )

  // Send and read transitions pending -> read, then stays read.
  const sent = sendCoordinationMessage(sender, ACTOR_B, 'Check this', { now })
  const firstRead = readCoordinationMessageResult(recipient, sent.id, {
    now: now + 5,
  })
  assert.deepEqual(firstRead, {
    id: sent.id,
    status: 'read',
    fromActorId: ACTOR_A,
    fromHarness: 'codex',
    text: 'Check this',
  })

  const secondRead = readCoordinationMessageResult(recipient, sent.id)
  assert.equal(secondRead.status, 'read')

  // Acknowledge transitions read -> acknowledged and is idempotent.
  assert.deepEqual(
    acknowledgeCoordinationMessageResult(recipient, sent.id, { now: now + 10 }),
    { id: sent.id, status: 'acknowledged', acknowledged: true },
  )
  assert.deepEqual(acknowledgeCoordinationMessageResult(recipient, sent.id), {
    id: sent.id,
    status: 'acknowledged',
    acknowledged: true,
  })

  // Reading and acknowledging an expired message returns expired.
  const expiring = sendCoordinationMessage(sender, ACTOR_B, 'Expires soon', {
    now,
  })
  assert.equal(
    readCoordinationMessageResult(recipient, expiring.id, {
      now: now + MAILBOX_TTL_MS,
    }).status,
    'expired',
  )
  assert.deepEqual(
    acknowledgeCoordinationMessageResult(recipient, expiring.id, {
      now: now + MAILBOX_TTL_MS,
    }),
    { id: expiring.id, status: 'expired', acknowledged: false },
  )

  // Mismatched toActorId inside message record fails read.
  writeRawMessage(
    root,
    ACTOR_B,
    MESSAGE_ID_2,
    makeMessage({ id: MESSAGE_ID_2, toActorId: ACTOR_C }),
  )
  assert.throws(
    () => readCoordinationMessageResult(recipient, MESSAGE_ID_2, { now }),
    /Message was not found for this session\./,
  )
})

test('withFileLock handles lock contention, timeouts, permission errors, and lock tampering', t => {
  const { protectedPaths, recipient, root, sender, tempDir } = createSandbox(t)
  const now = Date.now() - 1000
  observeCoordinationSession(recipient, { now })
  const sent = sendCoordinationMessage(sender, ACTOR_B, 'Lock test', { now })

  // EEXIST contention followed by deadline timeout.
  const msgFile = messagePath(root, ACTOR_B, sent.id)
  const lockFile = `${msgFile}.lock`
  writeFileSync(lockFile, '', { mode: 0o600 })
  const nowTimes = [1000, 1000, 12_000]
  let idx = 0
  const nowMock = t.mock.method(Date, 'now', () => {
    const value = nowTimes[idx] ?? 12_000
    idx += 1
    return value
  })
  assert.throws(
    () => readCoordinationMessageResult(recipient, sent.id, { now }),
    /Coordination record is busy\./,
  )
  nowMock.mock.restore()
  rmSync(lockFile)

  // Non-EEXIST lock creation error (0o500 inbox dir -> EACCES).
  const dir = inboxDirectory(root, ACTOR_B)
  chmodSync(dir, 0o500)
  protectedPaths.push(dir)
  assert.throws(
    () => readCoordinationMessageResult(recipient, sent.id, { now }),
    /Could not create a coordination update lock\./,
  )
  chmodSync(dir, 0o700)

  // Lock replaced with a symlink while held triggers cleanup tamper failure.
  const symlinkTarget = path.join(tempDir, 'decoy-lock')
  writeFileSync(symlinkTarget, '', { mode: 0o600 })
  const origParse = JSON.parse
  const parseMock = t.mock.method(
    JSON,
    'parse',
    (
      text: string,
      reviver?: (this: unknown, key: string, value: unknown) => unknown,
    ) => {
      rmSync(lockFile)
      symlinkSync(symlinkTarget, lockFile)
      return origParse.call(JSON, text, reviver)
    },
  )
  assert.throws(
    () => readCoordinationMessageResult(recipient, sent.id, { now }),
    /Could not safely remove the coordination update lock\./,
  )
  parseMock.mock.restore()
  rmSync(lockFile, { force: true })

  // Callback failure still propagates original error even if lock is missing during cleanup.
  const failParseMock = t.mock.method(JSON, 'parse', () => {
    rmSync(lockFile, { force: true })
    throw new Error('simulated-parse-failure')
  })
  assert.throws(
    () => readCoordinationMessageResult(recipient, sent.id, { now }),
    /Coordination record is unreadable or malformed\./,
  )
  failParseMock.mock.restore()

  // Normal callback failure removes lock cleanly and rethrows original error.
  assert.throws(
    () => readCoordinationMessageResult(recipient, MESSAGE_ID_1, { now }),
    /Message was not found for this session\./,
  )
  assert.equal(readdirSync(dir).includes(`${MESSAGE_ID_1}.json.lock`), false)
})
