import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import type { Stats } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import process from 'node:process'
import { coordinationStateRoot, getKeelHomePath } from '../paths.mts'
import { isCoordinationHarness } from './identity.mts'

import type { CoordinationHarness } from './identity.mts'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

export const MAILBOX_TTL_MS = 24 * 60 * 60 * 1000
export const SESSION_RECENT_WINDOW_MS = 15 * 60 * 1000
export const MAX_MESSAGE_BYTES = 4096
export const MAX_MESSAGE_FILES_PER_INBOX = 100
export const MAX_MESSAGE_RECORD_BYTES = 32 * 1024

export type MessageStatus = 'acknowledged' | 'expired' | 'pending' | 'read'
export type SessionPresence = 'recently seen' | 'stale' | 'unknown'

export interface MailboxContext {
  readonly actorId: string
  readonly harness: CoordinationHarness
  readonly repoRoot: string
}

export interface ObservedSession {
  readonly actorId: string
  readonly harness: CoordinationHarness
  readonly lastSeenAt: number
}

export interface CoordinationSessionSummary {
  readonly actorId: string
  readonly harness: CoordinationHarness
  readonly presence: SessionPresence
}

export interface StoredMessage {
  readonly acknowledgedAt?: number | undefined
  readonly createdAt: number
  readonly expiresAt: number
  readonly fromActorId: string
  readonly fromHarness: CoordinationHarness
  readonly id: string
  readonly readAt?: number | undefined
  readonly status: 'acknowledged' | 'pending' | 'read'
  readonly text: string
  readonly toActorId: string
}

function isCurrentUser(uid: number): boolean {
  const currentUid = process.getuid?.()
  return currentUid === undefined || uid === currentUid
}

const ACTOR_ID_PATTERN = /^[0-9a-f]{16}$/
const MESSAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function fail(message: string): never {
  throw new Error(message)
}

export function mailboxRoot(context: MailboxContext): string {
  return coordinationStateRoot(context.repoRoot)
}

function sessionDirectory(root: string): string {
  return path.join(root, 'sessions')
}

function sessionPath(root: string, actorId: string): string {
  return path.join(sessionDirectory(root), `${actorId}.json`)
}

export function inboxDirectory(root: string, actorId: string): string {
  return path.join(root, 'messages', actorId)
}

export function messagePath(
  root: string,
  actorId: string,
  messageId: string,
): string {
  return path.join(inboxDirectory(root, actorId), `${messageId}.json`)
}

export function validateActorId(actorId: string): void {
  if (!ACTOR_ID_PATTERN.test(actorId)) {
    fail('Invalid coordination actor ID.')
  }
}

export function validateMessageId(messageId: string): void {
  if (!MESSAGE_ID_PATTERN.test(messageId)) {
    fail('Invalid coordination message ID.')
  }
}

export function validateContext(context: MailboxContext): void {
  validateActorId(context.actorId)
  if (!isCoordinationHarness(context.harness)) {
    fail('Invalid coordination harness.')
  }
  if (!path.isAbsolute(context.repoRoot)) {
    fail('Coordination repository root must be absolute.')
  }
}

function assertCoordinationChild(
  root: string,
  child: string,
  label: string,
): void {
  const relative = path.relative(root, child)
  if (
    path.isAbsolute(relative) ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`)
  ) {
    fail(`Coordination state path escaped ${label}.`)
  }
}

function assertSafeDirectoryInfo(
  info: Stats,
  config: { readonly checkPermissions: boolean },
): void {
  if (
    info.isSymbolicLink() ||
    !info.isDirectory() ||
    !isCurrentUser(info.uid) ||
    (config.checkPermissions && (info.mode & 0o022) !== 0)
  ) {
    fail('Local coordination state must not use symbolic-link directories.')
  }
}

function ensureDirectoryChain(socketHome: string, directory: string): void {
  const segments = path.relative(socketHome, directory).split(path.sep)
  let current = socketHome
  for (let i = 0, { length } = segments; i < length; i += 1) {
    current = path.join(current, segments[i]!)
    try {
      mkdirSync(current, { mode: 0o700 })
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null
          ? Reflect.get(error, 'code')
          : undefined
      if (code !== 'EEXIST') {
        fail('Could not create the local coordination directory.')
      }
    }
    try {
      assertSafeDirectoryInfo(lstatSync(current), { checkPermissions: true })
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('Local coordination')
      ) {
        throw error
      }
      fail('Could not inspect the local coordination directory.')
    }
  }
}

export function ensureSafeDirectory(root: string, directory: string): void {
  const socketHome = getKeelHomePath()
  assertCoordinationChild(socketHome, directory, 'the local Keel home')
  assertCoordinationChild(root, directory, 'its repository namespace')

  try {
    mkdirSync(socketHome, { mode: 0o700, recursive: true })
  } catch {
    fail('Could not create the local coordination directory.')
  }
  const current = socketHome
  let info
  try {
    info = lstatSync(current)
  } catch {
    fail('Could not inspect the local coordination directory.')
  }
  assertSafeDirectoryInfo(info, { checkPermissions: false })
  if ((info.mode & 0o022) !== 0) {
    fail(
      'Local coordination directories must belong to you and block group writes.',
    )
  }
  ensureDirectoryChain(socketHome, directory)
}

export function existingSafeDirectory(
  root: string,
  directory: string,
): boolean {
  const socketHome = getKeelHomePath()
  assertCoordinationChild(socketHome, directory, 'the local Keel home')
  assertCoordinationChild(root, directory, 'its repository namespace')

  const fromHome = path.relative(socketHome, directory)
  const segments = fromHome ? fromHome.split(path.sep) : []
  let current = socketHome
  for (let i = -1, { length } = segments; i < length; i += 1) {
    if (i >= 0) {
      current = path.join(current, segments[i]!)
    }
    let info
    try {
      info = lstatSync(current)
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null
          ? Reflect.get(error, 'code')
          : undefined
      if (code === 'ENOENT') {
        return false
      }
      fail('Could not inspect the local coordination directory.')
    }
    assertSafeDirectoryInfo(info, { checkPermissions: i >= 0 })
  }
  return true
}

export function readJsonFile<T>(file: string, maxBytes: number): T | undefined {
  let descriptor: number
  try {
    descriptor = openSync(
      file,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    )
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null
        ? Reflect.get(error, 'code')
        : undefined
    if (code === 'ENOENT') {
      return undefined
    }
    fail('Could not safely open a coordination record.')
  }
  try {
    validateCoordinationRecordStat(fstatSync(descriptor), maxBytes)
    const { buffer, bytesRead } = readCoordinationRecord(descriptor, maxBytes)
    if (bytesRead > maxBytes) {
      fail('Coordination record exceeds its size limit.')
    }
    return JSON.parse(buffer.toString('utf8', 0, bytesRead)) as T
  } catch {
    fail('Coordination record is unreadable or malformed.')
  } finally {
    closeSync(descriptor)
  }
}

function validateCoordinationRecordStat(stat: Stats, maxBytes: number): void {
  if (
    !stat.isFile() ||
    stat.size > maxBytes ||
    stat.nlink !== 1 ||
    !isCurrentUser(stat.uid) ||
    (stat.mode & 0o077) !== 0
  ) {
    fail('Coordination record is not a bounded regular file.')
  }
}

function readCoordinationRecord(
  descriptor: number,
  maxBytes: number,
): { readonly buffer: Buffer; readonly bytesRead: number } {
  const buffer = Buffer.alloc(maxBytes + 1)
  let bytesRead = 0
  while (bytesRead < buffer.length) {
    const count = readSync(
      descriptor,
      buffer,
      bytesRead,
      buffer.length - bytesRead,
      bytesRead,
    )
    if (count === 0) {
      break
    }
    bytesRead += count
  }
  return { buffer, bytesRead }
}

function assertRegularFileOrMissing(file: string): void {
  try {
    const stat = lstatSync(file)
    if (
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      !isCurrentUser(stat.uid) ||
      (stat.mode & 0o077) !== 0
    ) {
      fail('Coordination record path must be a regular file.')
    }
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null
        ? Reflect.get(error, 'code')
        : undefined
    if (code !== 'ENOENT') {
      throw error
    }
  }
}

export function writeAtomicJson(
  root: string,
  file: string,
  value: unknown,
  maxBytes: number,
): void {
  const directory = path.dirname(file)
  ensureSafeDirectory(root, directory)
  assertRegularFileOrMissing(file)
  const contents = JSON.stringify(value)
  if (Buffer.byteLength(contents, 'utf8') > maxBytes) {
    fail('Coordination record exceeds its size limit.')
  }
  const temporary = path.join(directory, `.tmp-${crypto.randomUUID()}`)
  let descriptor: number | undefined
  try {
    descriptor = openSync(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        (constants.O_NOFOLLOW ?? 0),
      0o600,
    )
    writeFileSync(descriptor, contents, 'utf8')
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporary, file)
  } catch {
    if (descriptor !== undefined) {
      closeSync(descriptor)
    }
    try {
      safeDeleteSync(temporary)
    } catch {
      // A failed cleanup leaves only an inaccessible temporary record.
    }
    fail('Could not atomically write a coordination record.')
  }
}

function parseObservedSession(value: unknown): ObservedSession | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const row = value as Partial<ObservedSession>
  if (
    typeof row.actorId !== 'string' ||
    !ACTOR_ID_PATTERN.test(row.actorId) ||
    !isCoordinationHarness(row.harness) ||
    typeof row.lastSeenAt !== 'number' ||
    !Number.isSafeInteger(row.lastSeenAt)
  ) {
    return undefined
  }
  return row as ObservedSession
}

export function observedSession(
  root: string,
  actorId: string,
): ObservedSession | undefined {
  validateActorId(actorId)
  if (!existingSafeDirectory(root, sessionDirectory(root))) {
    return undefined
  }
  const row = readJsonFile<unknown>(sessionPath(root, actorId), 512)
  const session = parseObservedSession(row)
  return session?.actorId === actorId ? session : undefined
}

export function coordinationActorLabel(
  repoRoot: string | undefined,
  actorId: string,
): string {
  validateActorId(actorId)
  if (!repoRoot || !path.isAbsolute(repoRoot)) {
    return 'unknown/legacy'
  }
  const session = observedSession(coordinationStateRoot(repoRoot), actorId)
  return session ? `${session.harness} session` : 'unknown/legacy'
}

export function observeCoordinationSession(
  context: MailboxContext,
  options: { readonly now?: number | undefined } = {},
): SessionPresence {
  const now = options.now ?? Date.now()
  validateContext(context)
  const root = mailboxRoot(context)
  const session: ObservedSession = {
    actorId: context.actorId,
    harness: context.harness,
    lastSeenAt: now,
  }
  writeAtomicJson(root, sessionPath(root, context.actorId), session, 512)
  return 'recently seen'
}

export function coordinationSessionPresence(
  context: MailboxContext,
  actorId: string,
  options: { readonly now?: number | undefined } = {},
): SessionPresence {
  const now = options.now ?? Date.now()
  validateContext(context)
  const session = observedSession(mailboxRoot(context), actorId)
  if (!session) {
    return 'unknown'
  }
  return now >= session.lastSeenAt &&
    now - session.lastSeenAt <= SESSION_RECENT_WINDOW_MS
    ? 'recently seen'
    : 'stale'
}

export function listObservedCoordinationSessions(
  context: MailboxContext,
  options: { readonly now?: number | undefined } = {},
): readonly CoordinationSessionSummary[] {
  const now = options.now ?? Date.now()
  validateContext(context)
  const root = mailboxRoot(context)
  const directory = sessionDirectory(root)
  if (!existingSafeDirectory(root, directory)) {
    return []
  }
  const names = readdirSync(directory).filter(name => name.endsWith('.json'))
  const sessions: CoordinationSessionSummary[] = []
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    const actorId = name.slice(0, -5)
    if (!ACTOR_ID_PATTERN.test(actorId)) {
      fail('Session directory contains an invalid record filename.')
    }
    const session = observedSession(root, actorId)
    if (!session) {
      fail('Session directory contains an invalid record.')
    }
    sessions.push({
      actorId,
      harness: session.harness,
      presence:
        now >= session.lastSeenAt &&
        now - session.lastSeenAt <= SESSION_RECENT_WINDOW_MS
          ? 'recently seen'
          : 'stale',
    })
  }
  return sessions.toSorted((left, right) =>
    left.actorId.localeCompare(right.actorId),
  )
}

export { sendCoordinationMessage } from './mailbox/messages.mts'
export {
  acknowledgeCoordinationMessage,
  listCoordinationInbox,
  readCoordinationMessage,
} from './mailbox/format.mts'
