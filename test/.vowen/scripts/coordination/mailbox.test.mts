import assert from 'node:assert/strict'
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  acknowledgeCoordinationMessage,
  coordinationActorLabel,
  coordinationSessionPresence,
  ensureSafeDirectory,
  existingSafeDirectory,
  inboxDirectory,
  listCoordinationInbox,
  listObservedCoordinationSessions,
  MAILBOX_TTL_MS,
  mailboxRoot,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGE_FILES_PER_INBOX,
  MAX_MESSAGE_RECORD_BYTES,
  messagePath,
  observeCoordinationSession,
  observedSession,
  readCoordinationMessage,
  readJsonFile,
  sendCoordinationMessage,
  SESSION_RECENT_WINDOW_MS,
  validateActorId,
  validateContext,
  validateMessageId,
  writeAtomicJson,
} from '../../../../.vowen/scripts/coordination/mailbox.mts'
import type { MailboxContext } from '../../../../.vowen/scripts/coordination/mailbox.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const ACTOR_A = '0123456789abcdef'
const ACTOR_B = 'fedcba9876543210'
const MESSAGE_ID = '11111111-2222-4333-8444-555555555555'

function createSandbox(t: test.TestContext): {
  readonly context: MailboxContext
  readonly protectedPaths: string[]
  readonly repoRoot: string
  readonly root: string
  readonly tempDir: string
  readonly vowenHome: string
} {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mailbox-test-'))
  const vowenHome = path.join(tempDir, 'vowen-home')
  const repoRoot = path.join(tempDir, 'repo')
  mkdirSync(repoRoot, { recursive: true })
  setPath('socket-user-dir', vowenHome)
  clearPath('socket-tool-cache-dir')

  const protectedPaths: string[] = []
  t.after(() => {
    for (let i = protectedPaths.length - 1; i >= 0; i -= 1) {
      try {
        chmodSync(protectedPaths[i]!, 0o700)
      } catch {
        // Ignore missing paths during cleanup.
      }
    }
    clearPath('socket-user-dir')
    clearPath('socket-tool-cache-dir')
    rmSync(tempDir, { recursive: true, force: true })
  })

  const context: MailboxContext = {
    actorId: ACTOR_A,
    harness: 'codex',
    repoRoot,
  }
  return {
    context,
    protectedPaths,
    repoRoot,
    root: mailboxRoot(context),
    tempDir,
    vowenHome,
  }
}

test('mailbox constants, path helpers, and barrel re-exports are exposed', () => {
  assert.equal(MAILBOX_TTL_MS, 24 * 60 * 60 * 1000)
  assert.equal(SESSION_RECENT_WINDOW_MS, 15 * 60 * 1000)
  assert.equal(MAX_MESSAGE_BYTES, 4096)
  assert.equal(MAX_MESSAGE_FILES_PER_INBOX, 100)
  assert.equal(MAX_MESSAGE_RECORD_BYTES, 32 * 1024)
  assert.equal(typeof sendCoordinationMessage, 'function')
  assert.equal(typeof listCoordinationInbox, 'function')
  assert.equal(typeof readCoordinationMessage, 'function')
  assert.equal(typeof acknowledgeCoordinationMessage, 'function')

  const root = '/tmp/coord-root'
  assert.equal(
    inboxDirectory(root, ACTOR_A),
    path.join(root, 'messages', ACTOR_A),
  )
  assert.equal(
    messagePath(root, ACTOR_A, MESSAGE_ID),
    path.join(root, 'messages', ACTOR_A, `${MESSAGE_ID}.json`),
  )
})

test('validateActorId, validateMessageId, and validateContext enforce invariants', () => {
  assert.doesNotThrow(() => validateActorId(ACTOR_A))
  assert.throws(
    () => validateActorId('not-hex'),
    /Invalid coordination actor ID\./,
  )
  assert.throws(
    () => validateActorId('0123456789ABCDEF'),
    /Invalid coordination actor ID\./,
  )

  assert.doesNotThrow(() => validateMessageId(MESSAGE_ID))
  assert.throws(
    () => validateMessageId('bad-id'),
    /Invalid coordination message ID\./,
  )

  assert.doesNotThrow(() =>
    validateContext({
      actorId: ACTOR_A,
      harness: 'claude',
      repoRoot: '/tmp/repo',
    }),
  )
  assert.throws(
    () =>
      validateContext({
        actorId: 'bad',
        harness: 'codex',
        repoRoot: '/tmp/repo',
      }),
    /Invalid coordination actor ID\./,
  )
  assert.throws(
    () =>
      validateContext({
        actorId: ACTOR_A,
        harness: 'invalid' as MailboxContext['harness'],
        repoRoot: '/tmp/repo',
      }),
    /Invalid coordination harness\./,
  )
  assert.throws(
    () =>
      validateContext({
        actorId: ACTOR_A,
        harness: 'opencode',
        repoRoot: 'relative/repo',
      }),
    /Coordination repository root must be absolute\./,
  )
})

test('ensureSafeDirectory and existingSafeDirectory reject escaped paths', t => {
  const { root, vowenHome } = createSandbox(t)

  assert.throws(
    () => ensureSafeDirectory(root, path.dirname(vowenHome)),
    /Coordination state path escaped the local Vowen home\./,
  )
  assert.throws(
    () =>
      ensureSafeDirectory(root, path.join(path.dirname(vowenHome), 'other')),
    /Coordination state path escaped the local Vowen home\./,
  )
  assert.throws(
    () =>
      ensureSafeDirectory(
        root,
        path.join(vowenHome, '_vowen', 'coordination', 'other-repo'),
      ),
    /Coordination state path escaped its repository namespace\./,
  )

  assert.throws(
    () => existingSafeDirectory(root, path.join(vowenHome, '..', 'outside')),
    /Coordination state path escaped the local Vowen home\./,
  )
  assert.throws(
    () =>
      existingSafeDirectory(
        root,
        path.join(vowenHome, '_vowen', 'coordination', 'other-repo'),
      ),
    /Coordination state path escaped its repository namespace\./,
  )
})

test('ensureSafeDirectory validates vowenHome and directory chain', t => {
  const { protectedPaths, root, tempDir, vowenHome } = createSandbox(t)

  // Missing vowenHome gets created along with nested directory.
  const nested = path.join(root, 'sessions')
  ensureSafeDirectory(root, nested)
  assert.equal(existingSafeDirectory(root, nested), true)

  // existingSafeDirectory returns true when directory === vowenHome (empty relative).
  assert.equal(existingSafeDirectory(vowenHome, vowenHome), true)

  // Group/world-writable vowenHome fails check.
  chmodSync(vowenHome, 0o775)
  protectedPaths.push(vowenHome)
  assert.throws(
    () => ensureSafeDirectory(root, nested),
    /Local coordination directories must belong to you and block group writes\./,
  )
  chmodSync(vowenHome, 0o700)

  // Group/world-writable intermediate directory fails ensureDirectoryChain.
  chmodSync(root, 0o777)
  protectedPaths.push(root)
  assert.throws(
    () => ensureSafeDirectory(root, nested),
    /Local coordination state must not use symbolic-link directories\./,
  )
  chmodSync(root, 0o700)

  // Ownership mismatch triggers isCurrentUser failure.
  const uidMock = t.mock.method(process, 'getuid', () => 999_999)
  assert.throws(
    () => ensureSafeDirectory(root, nested),
    /Local coordination state must not use symbolic-link directories\./,
  )
  uidMock.mock.restore()

  // Undefined getuid (e.g. Windows) is treated as current user.
  const undefUidMock = t.mock.method(
    process,
    'getuid',
    () => undefined as unknown as number,
  )
  assert.doesNotThrow(() => ensureSafeDirectory(root, nested))
  undefUidMock.mock.restore()

  // Intermediate segment replaced by symlink fails.
  const badSub = path.join(root, 'symlink-sub')
  const symlinkTarget = path.join(tempDir, 'outside-dir')
  mkdirSync(symlinkTarget, { mode: 0o700 })
  symlinkSync(symlinkTarget, badSub)
  assert.throws(
    () => ensureSafeDirectory(root, badSub),
    /Local coordination state must not use symbolic-link directories\./,
  )

  // Intermediate segment replaced by a regular file fails.
  const fileSub = path.join(root, 'file-sub')
  writeFileSync(fileSub, 'x', { mode: 0o600 })
  assert.throws(
    () => ensureSafeDirectory(root, fileSub),
    /Local coordination state must not use symbolic-link directories\./,
  )

  // Read-only vowenHome prevents creating a new child directory.
  const readOnlyHome = path.join(tempDir, 'ro-home')
  mkdirSync(readOnlyHome, { mode: 0o500 })
  protectedPaths.push(readOnlyHome)
  setPath('socket-user-dir', readOnlyHome)
  const roRoot = path.join(readOnlyHome, '_vowen', 'coordination', 'r1')
  assert.throws(
    () => ensureSafeDirectory(roRoot, path.join(roRoot, 'sessions')),
    /Could not create the local coordination directory\./,
  )

  // Uncreatable vowenHome (parent is a regular file) triggers mkdirSync catch.
  const blockingFile = path.join(tempDir, 'blocking-file')
  writeFileSync(blockingFile, 'x')
  setPath('socket-user-dir', path.join(blockingFile, 'home'))
  assert.throws(
    () =>
      ensureSafeDirectory(
        path.join(blockingFile, 'home', '_vowen'),
        path.join(blockingFile, 'home', '_vowen'),
      ),
    /Could not create the local coordination directory\./,
  )
})

test('existingSafeDirectory handles missing and unreadable directories', t => {
  const { protectedPaths, root, vowenHome } = createSandbox(t)
  const nested = path.join(root, 'sessions')

  // Does not exist yet.
  assert.equal(existingSafeDirectory(root, nested), false)

  // Create root and sessions, then strip search bit on root so lstatSync(nested) gets EACCES.
  ensureSafeDirectory(root, nested)
  chmodSync(root, 0o600)
  protectedPaths.push(root)
  assert.throws(
    () => existingSafeDirectory(root, nested),
    /Could not inspect the local coordination directory\./,
  )
  chmodSync(root, 0o700)

  // Symlinked vowenHome is rejected by existingSafeDirectory.
  rmSync(vowenHome, { recursive: true, force: true })
  const target = path.join(path.dirname(vowenHome), 'symlink-home-target')
  mkdirSync(target, { mode: 0o700 })
  symlinkSync(target, vowenHome)
  assert.throws(
    () => existingSafeDirectory(vowenHome, vowenHome),
    /Local coordination state must not use symbolic-link directories\./,
  )
})

test('readJsonFile and writeAtomicJson validate permissions, size, links, and atomicity', t => {
  const { protectedPaths, root } = createSandbox(t)
  const dir = path.join(root, 'sessions')
  ensureSafeDirectory(root, dir)

  // Missing file returns undefined.
  const targetFile = path.join(dir, `${ACTOR_A}.json`)
  assert.equal(readJsonFile(targetFile, 512), undefined)

  // Valid write and read (and overwrite).
  writeAtomicJson(root, targetFile, { ok: 1 }, 512)
  assert.deepEqual(readJsonFile<{ ok: number }>(targetFile, 512), { ok: 1 })
  writeAtomicJson(root, targetFile, { ok: 2 }, 512)
  assert.deepEqual(readJsonFile<{ ok: number }>(targetFile, 512), { ok: 2 })

  // Exceeding maxBytes on write fails.
  assert.throws(
    () => writeAtomicJson(root, targetFile, { big: 'x'.repeat(600) }, 128),
    /Coordination record exceeds its size limit\./,
  )

  // Exceeding maxBytes on read fails.
  assert.throws(
    () => readJsonFile(targetFile, 2),
    /Coordination record is unreadable or malformed\./,
  )

  // Malformed JSON fails on read.
  const malformed = path.join(dir, 'malformed.json')
  writeFileSync(malformed, '{bad', { mode: 0o600 })
  assert.throws(
    () => readJsonFile(malformed, 512),
    /Coordination record is unreadable or malformed\./,
  )

  // Group-readable file fails both read and write.
  chmodSync(targetFile, 0o644)
  assert.throws(
    () => readJsonFile(targetFile, 512),
    /Coordination record is unreadable or malformed\./,
  )
  assert.throws(
    () => writeAtomicJson(root, targetFile, { ok: 3 }, 512),
    /Coordination record path must be a regular file\./,
  )
  chmodSync(targetFile, 0o600)

  // Hardlinked file fails (nlink !== 1).
  const hardlink = path.join(dir, 'hardlink.json')
  linkSync(targetFile, hardlink)
  assert.throws(
    () => readJsonFile(targetFile, 512),
    /Coordination record is unreadable or malformed\./,
  )
  assert.throws(
    () => writeAtomicJson(root, targetFile, { ok: 3 }, 512),
    /Coordination record path must be a regular file\./,
  )
  rmSync(hardlink)

  // Ownership mismatch fails read/write.
  const uidMock = t.mock.method(process, 'getuid', () => 999_999)
  assert.throws(
    () => readJsonFile(targetFile, 512),
    /Coordination record is unreadable or malformed\./,
  )
  uidMock.mock.restore()

  const realUid = process.getuid!()
  let uidCallCount = 0
  const writeUidMock = t.mock.method(process, 'getuid', () => {
    uidCallCount += 1
    // First 5 checks validate vowenHome + 4 directory segments; 6th check is assertRegularFileOrMissing.
    return uidCallCount <= 5 ? realUid : 999_999
  })
  assert.throws(
    () => writeAtomicJson(root, targetFile, { ok: 3 }, 512),
    /Coordination record path must be a regular file\./,
  )
  writeUidMock.mock.restore()

  // Symlink file fails openSync (O_NOFOLLOW) on read and lstatSync on write.
  const linkFile = path.join(dir, 'link.json')
  symlinkSync(targetFile, linkFile)
  assert.throws(
    () => readJsonFile(linkFile, 512),
    /Could not safely open a coordination record\./,
  )
  assert.throws(
    () => writeAtomicJson(root, linkFile, { ok: 4 }, 512),
    /Coordination record path must be a regular file\./,
  )

  // Directory at file path fails fstatSync (!isFile) on read and lstatSync on write.
  const dirAsFile = path.join(dir, 'subdir.json')
  mkdirSync(dirAsFile, { mode: 0o700 })
  assert.throws(
    () => readJsonFile(dirAsFile, 512),
    /Coordination record is unreadable or malformed\./,
  )
  assert.throws(
    () => writeAtomicJson(root, dirAsFile, { ok: 5 }, 512),
    /Coordination record path must be a regular file\./,
  )

  // Directory without execute bit causes assertRegularFileOrMissing lstatSync to rethrow EACCES.
  chmodSync(dir, 0o600)
  protectedPaths.push(dir)
  assert.throws(() => writeAtomicJson(root, targetFile, { ok: 6 }, 512))

  // Directory with 0o500 (no write) causes writeAtomicJson openSync(temporary) to fail and clean up.
  chmodSync(dir, 0o500)
  assert.throws(
    () => writeAtomicJson(root, path.join(dir, 'new.json'), { ok: 7 }, 512),
    /Could not atomically write a coordination record\./,
  )
})

test('observedSession, coordinationActorLabel, observeCoordinationSession, presence, and listing', t => {
  const { context, repoRoot, root } = createSandbox(t)

  // Before any session directory exists.
  assert.equal(observedSession(root, ACTOR_A), undefined)
  assert.equal(coordinationActorLabel(undefined, ACTOR_A), 'unknown/legacy')
  assert.equal(
    coordinationActorLabel('relative/path', ACTOR_A),
    'unknown/legacy',
  )
  assert.equal(coordinationActorLabel(repoRoot, ACTOR_A), 'unknown/legacy')
  assert.equal(
    coordinationSessionPresence(context, ACTOR_A, { now: 1000 }),
    'unknown',
  )
  assert.deepEqual(listObservedCoordinationSessions(context, { now: 1000 }), [])

  // Observe session with explicit timestamp and verify label/presence.
  const t0 = 1_700_000_000_000
  assert.equal(
    observeCoordinationSession(context, { now: t0 }),
    'recently seen',
  )
  assert.deepEqual(observedSession(root, ACTOR_A), {
    actorId: ACTOR_A,
    harness: 'codex',
    lastSeenAt: t0,
  })
  assert.equal(coordinationActorLabel(repoRoot, ACTOR_A), 'codex session')
  assert.equal(
    coordinationSessionPresence(context, ACTOR_A, {
      now: t0 + SESSION_RECENT_WINDOW_MS,
    }),
    'recently seen',
  )
  assert.equal(
    coordinationSessionPresence(context, ACTOR_A, {
      now: t0 + SESSION_RECENT_WINDOW_MS + 1,
    }),
    'stale',
  )
  assert.equal(
    coordinationSessionPresence(context, ACTOR_A, { now: t0 - 1 }),
    'stale',
  )

  // Observe a second session and verify default now + sorting + non-json ignore.
  const otherContext: MailboxContext = {
    actorId: ACTOR_B,
    harness: 'claude',
    repoRoot,
  }
  assert.equal(observeCoordinationSession(otherContext), 'recently seen')
  assert.equal(
    coordinationSessionPresence(otherContext, ACTOR_B),
    'recently seen',
  )
  writeFileSync(path.join(root, 'sessions', 'README.txt'), 'ignore', {
    mode: 0o600,
  })

  const listNow = Date.now()
  const sessions = listObservedCoordinationSessions(context, { now: listNow })
  assert.deepEqual(sessions, [
    { actorId: ACTOR_A, harness: 'codex', presence: 'stale' },
    { actorId: ACTOR_B, harness: 'claude', presence: 'recently seen' },
  ])
  assert.equal(listObservedCoordinationSessions(context).length, 2)

  // Invalid session payloads return undefined from observedSession.
  const sessionFileA = path.join(root, 'sessions', `${ACTOR_A}.json`)
  writeAtomicJson(root, sessionFileA, null, 512)
  assert.equal(observedSession(root, ACTOR_A), undefined)
  writeAtomicJson(
    root,
    sessionFileA,
    { actorId: ACTOR_B, harness: 'codex', lastSeenAt: t0 },
    512,
  )
  assert.equal(observedSession(root, ACTOR_A), undefined)
  writeAtomicJson(
    root,
    sessionFileA,
    { actorId: ACTOR_A, harness: 'unknown', lastSeenAt: t0 },
    512,
  )
  assert.equal(observedSession(root, ACTOR_A), undefined)
  writeAtomicJson(
    root,
    sessionFileA,
    { actorId: ACTOR_A, harness: 'codex', lastSeenAt: 1.5 },
    512,
  )
  assert.equal(observedSession(root, ACTOR_A), undefined)

  // listObservedCoordinationSessions rejects invalid record contents.
  assert.throws(
    () => listObservedCoordinationSessions(context, { now: listNow }),
    /Session directory contains an invalid record\./,
  )

  // listObservedCoordinationSessions rejects invalid record filenames.
  observeCoordinationSession(context, { now: t0 })
  writeFileSync(path.join(root, 'sessions', 'bad-actor.json'), '{}', {
    mode: 0o600,
  })
  assert.throws(
    () => listObservedCoordinationSessions(context, { now: listNow }),
    /Session directory contains an invalid record filename\./,
  )
})
