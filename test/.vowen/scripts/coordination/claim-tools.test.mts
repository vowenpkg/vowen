import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  claimStoreRoot,
  mutateClaimStore,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import {
  claimPaths,
  handoffPaths,
  listClaims,
  releasePaths,
  whoOwns,
} from '../../../../.vowen/scripts/coordination/claim-tools.mts'
import type { ClaimContext } from '../../../../.vowen/scripts/coordination/claim-tools.mts'
import { observeCoordinationSession } from '../../../../.vowen/scripts/coordination/mailbox.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const ACTOR_A = '0123456789abcdef'
const ACTOR_B = 'fedcba9876543210'
const ACTOR_C = 'abcdef0123456789'

function createSandbox(t: test.TestContext): {
  readonly contextA: ClaimContext
  readonly contextB: ClaimContext
  readonly repoRoot: string
  readonly tempDir: string
} {
  const rawTempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-tools-'))
  const tempDir = realpathSync(rawTempDir)
  const repoRoot = path.join(tempDir, 'repo')
  mkdirSync(repoRoot, { recursive: true })
  setPath('socket-user-dir', tempDir)
  clearPath('socket-tool-cache-dir')

  t.after(() => {
    clearPath('socket-user-dir')
    clearPath('socket-tool-cache-dir')
    rmSync(rawTempDir, { recursive: true, force: true })
  })

  return {
    contextA: {
      actorId: ACTOR_A,
      harness: 'codex',
      label: 'codex A',
      projectDir: repoRoot,
    },
    contextB: {
      actorId: ACTOR_B,
      harness: 'claude',
      label: 'claude B',
      projectDir: repoRoot,
    },
    repoRoot,
    tempDir,
  }
}

test('claimPaths and releasePaths handle validation, conflicts, partial release, and full release', t => {
  const { contextA, contextB, repoRoot } = createSandbox(t)
  const file1 = path.join(repoRoot, 'src', 'one.ts')
  const file2 = path.join(repoRoot, 'src', 'two.ts')

  assert.equal(
    claimPaths(contextA, [], 'empty'),
    'No paths given, so nothing was claimed.',
  )
  assert.match(
    claimPaths(
      { actorId: undefined, harness: 'codex', projectDir: repoRoot },
      [file1],
      'n',
    ),
    /Cannot change path claims without a session identity\./,
  )
  assert.match(
    claimPaths(
      { actorId: 'bad-id', harness: 'codex', projectDir: repoRoot },
      [file1],
      'n',
    ),
    /Cannot change path claims without a session identity\./,
  )
  assert.match(
    claimPaths(
      { actorId: ACTOR_A, harness: undefined, projectDir: repoRoot },
      [file1],
      'n',
    ),
    /Cannot change path claims without a session identity\./,
  )

  assert.match(
    releasePaths(
      { actorId: undefined, harness: 'codex', projectDir: repoRoot },
      [file1],
    ),
    /Cannot change path claims without a session identity\./,
  )
  assert.equal(
    releasePaths(contextA, [file1]),
    'You hold no claims, so nothing was released.',
  )

  assert.equal(
    claimPaths(contextA, [file1, file2], 'editing both'),
    'Claimed 2 path(s). Peers asking who_owns them now see you.',
  )

  // Conflict against actor A with label and note.
  const conflictWithLabel = claimPaths(contextB, [file1], 'overlap')
  assert.match(conflictWithLabel, /Refused: a live peer already holds/)
  assert.match(conflictWithLabel, /codex A: editing both/)

  // Conflict against actor C without label and without note.
  const file3 = path.join(repoRoot, 'src', 'three.ts')
  const unlabeledContext: ClaimContext = {
    actorId: ACTOR_C,
    harness: 'opencode',
    projectDir: repoRoot,
  }
  assert.equal(
    claimPaths(unlabeledContext, [file3], ''),
    'Claimed 1 path(s). Peers asking who_owns them now see you.',
  )
  const conflictNoLabel = claimPaths(contextB, [file3], 'overlap')
  assert.match(conflictNoLabel, new RegExp(`${ACTOR_C}: no note`))

  // Partial release keeps actor in store.
  assert.equal(
    releasePaths(contextA, [file1]),
    'Released 1 path(s); you still hold 1.',
  )
  // Full release removes actor from store.
  assert.equal(
    releasePaths(contextA, [file2]),
    'Released 1 path(s); you still hold 0.',
  )
})

test('handoffPaths handles refusals, mailbox notification, partial and full handoffs', t => {
  const { contextA, contextB, repoRoot } = createSandbox(t)
  const file1 = path.join(repoRoot, 'src', 'a.ts')
  const file2 = path.join(repoRoot, 'src', 'b.ts')
  const file3 = path.join(repoRoot, 'src', 'c.ts')

  const missingId = handoffPaths(
    { actorId: undefined, harness: 'codex', projectDir: repoRoot },
    ACTOR_B,
    [file1],
    'note',
  )
  assert.equal(missingId.ok, false)
  assert.equal(missingId.status, 'missing-identity')

  const badRecipient = handoffPaths(contextA, 'not-hex', [file1], 'note')
  assert.equal(badRecipient.ok, false)
  assert.equal(badRecipient.status, 'invalid-recipient')

  const sameSession = handoffPaths(contextA, ACTOR_A, [file1], 'note')
  assert.equal(sameSession.ok, false)
  assert.equal(sameSession.status, 'same-session')

  const emptyRequest = handoffPaths(contextA, ACTOR_B, [], 'note')
  assert.equal(emptyRequest.ok, false)
  assert.equal(emptyRequest.status, 'empty-request')

  const unknownRecipient = handoffPaths(contextA, ACTOR_B, [file1], 'note')
  assert.equal(unknownRecipient.ok, false)
  assert.equal(unknownRecipient.status, 'unknown-recipient')

  // Observe recipient session in mailbox so recipient is known without prior claims.
  observeCoordinationSession({
    actorId: ACTOR_B,
    harness: 'claude',
    repoRoot,
  })
  claimPaths(contextA, [file1, file2], 'work')

  const unowned = handoffPaths(contextA, ACTOR_B, [file1, file3], 'take over')
  assert.equal(unowned.ok, false)
  assert.equal(unowned.status, 'unowned-paths')
  assert.deepEqual(unowned.unmet, [file3])

  // Partial handoff with note queues mailbox notification.
  const partial = handoffPaths(contextA, ACTOR_B, [file1], 'take a.ts')
  assert.equal(partial.ok, true)
  assert.equal(partial.status, 'transferred')
  assert.deepEqual(partial.moved, [file1])
  assert.equal(partial.notification.status, 'queued')
  assert.ok(partial.notification.messageId)
  assert.match(partial.message, /Mailbox notification queued:/)

  // Full handoff with empty note deletes sender from store and queues notification.
  const full = handoffPaths(contextA, ACTOR_B, [file2], '')
  assert.equal(full.ok, true)
  assert.equal(full.status, 'transferred')
  assert.equal(full.notification.status, 'queued')

  // Handoff when mailbox notification throws (note > MAX_MESSAGE_BYTES = 4096) still succeeds with failed notification.
  // ACTOR_A was already observed when sending the earlier handoff notification.
  const oversizedNote = 'x'.repeat(5000)
  const notifyCatch = handoffPaths(contextB, ACTOR_A, [file1], oversizedNote)
  assert.equal(notifyCatch.ok, true)
  assert.equal(notifyCatch.status, 'transferred')
  assert.equal(notifyCatch.notification.status, 'failed')
  assert.match(
    notifyCatch.message,
    /Handoff completed, but the mailbox notification could not be queued\./,
  )
})

test('handoffPaths works without projectDir using TMPDIR store and reports notification failed', t => {
  const { tempDir } = createSandbox(t)
  const tmpStoreBase = path.join(tempDir, 'tmp-store')
  mkdirSync(tmpStoreBase, { recursive: true })
  const previousTmpDir = process.env['TMPDIR']
  process.env['TMPDIR'] = tmpStoreBase
  t.after(() => {
    if (previousTmpDir === undefined) {
      delete process.env['TMPDIR']
    } else {
      process.env['TMPDIR'] = previousTmpDir
    }
  })

  const ctxA: ClaimContext = {
    actorId: ACTOR_A,
    harness: 'codex',
    projectDir: undefined,
  }
  const ctxB: ClaimContext = {
    actorId: ACTOR_B,
    harness: 'claude',
    projectDir: undefined,
  }
  const pathA = path.join(tempDir, 'alpha.ts')
  const pathB = path.join(tempDir, 'beta.ts')
  claimPaths(ctxA, [pathA], 'alpha')
  claimPaths(ctxB, [pathB], 'beta')

  const res = handoffPaths(ctxA, ACTOR_B, [pathA], 'no projectDir')
  assert.equal(res.ok, true)
  assert.equal(res.status, 'transferred')
  assert.equal(res.notification.status, 'failed')
  assert.match(
    res.message,
    /Handoff completed, but the mailbox notification could not be queued\./,
  )
})

test('whoOwns and listClaims format unclaimed, self, peer, unknown-caller, and abandoned states', t => {
  const { contextA, contextB, repoRoot } = createSandbox(t)
  const unclaimed = path.join(repoRoot, 'unclaimed.ts')
  const selfWithNote = path.join(repoRoot, 'self-note.ts')
  const selfNoNote = path.join(repoRoot, 'self-plain.ts')
  const peerWithNote = path.join(repoRoot, 'peer-note.ts')
  const peerNoNote = path.join(repoRoot, 'peer-plain.ts')
  const expiredFile = path.join(repoRoot, 'expired.ts')

  assert.equal(listClaims(contextA), 'Nobody holds a claim right now.')
  assert.equal(whoOwns(contextA, unclaimed), `${unclaimed} is unclaimed.`)

  claimPaths(contextA, [selfWithNote], 'mine')
  claimPaths(contextA, [selfNoNote], '')
  claimPaths(contextB, [peerWithNote], 'theirs')
  claimPaths(contextB, [peerNoNote], '')

  // Create an expired claim for ACTOR_C directly in the store.
  const storeRoot = claimStoreRoot(repoRoot)
  mutateClaimStore(storeRoot, actors => {
    const past = Date.now() - 10_000
    actors.set(ACTOR_C, {
      actorId: ACTOR_C,
      claims: [{ at: past - 1000, note: 'old work', path: expiredFile }],
      harness: 'opencode',
      identityKind: 'session',
      label: 'opencode session',
      leaseExpiresAt: past,
      updatedAt: past,
    })
  })

  // whoOwns as self (with label and without label).
  assert.equal(
    whoOwns(contextA, selfWithNote),
    `${selfWithNote} is yours: mine`,
  )
  assert.equal(
    whoOwns(
      { actorId: ACTOR_A, harness: 'codex', projectDir: repoRoot },
      selfNoNote,
    ),
    `${selfNoNote} is yours: no note`,
  )

  // whoOwns as peer (with note and without note).
  assert.match(
    whoOwns(contextA, peerWithNote),
    new RegExp(
      `^${peerWithNote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is held by unknown/legacy: theirs\\.`,
    ),
  )
  assert.match(
    whoOwns(contextA, peerNoNote),
    /is held by unknown\/legacy: no note\./,
  )

  // whoOwns as abandoned.
  assert.match(
    whoOwns(contextA, expiredFile),
    /was claimed by unknown\/legacy but that session is gone\./,
  )

  // whoOwns with undefined caller actorId (with note and without note).
  const anonContext: ClaimContext = {
    actorId: undefined,
    projectDir: repoRoot,
  }
  assert.match(
    whoOwns(anonContext, peerWithNote),
    /its relation to this session is unknown: theirs\./,
  )
  assert.match(
    whoOwns(anonContext, peerNoNote),
    /its relation to this session is unknown: no note\./,
  )

  // listClaims with labeled self, peer, and abandoned.
  const listAsSelf = listClaims(contextA)
  assert.match(listAsSelf, /^Current claims:/)
  assert.match(listAsSelf, /codex A \(0123456789abcdef\) \[held-by-self\] mine/)
  assert.match(
    listAsSelf,
    /unknown\/legacy \(fedcba9876543210\) \[held-by-peer\] theirs/,
  )
  assert.match(
    listAsSelf,
    /unknown\/legacy \(abcdef0123456789\) \[abandoned\] old work/,
  )

  // listClaims without context.label falls back to coordinationActorLabel.
  const listUnlabeled = listClaims({
    actorId: ACTOR_A,
    harness: 'codex',
    projectDir: repoRoot,
  })
  assert.match(
    listUnlabeled,
    /unknown\/legacy \(0123456789abcdef\) \[held-by-self\] mine/,
  )

  // listClaims with undefined caller actorId shows unknown for active and abandoned for expired.
  const listAnon = listClaims(anonContext)
  assert.match(listAnon, /\[unknown\] mine/)
  assert.match(listAnon, /\[abandoned\] old work/)
})
