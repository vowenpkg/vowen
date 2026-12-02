import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
} from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

import {
  claimStoreRoot,
  listActorClaims,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import { isCoordinationHarness } from '../identity.mts'
import {
  coordinationSessionPresence,
  ensureSafeDirectory,
  inboxDirectory,
  listObservedCoordinationSessions,
  MAILBOX_TTL_MS,
  mailboxRoot,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGE_FILES_PER_INBOX,
  messagePath,
  observeCoordinationSession,
  readJsonFile,
  validateActorId,
  validateContext,
  validateMessageId,
  writeAtomicJson,
} from '../mailbox.mts'

import type {
  MailboxContext,
  MessageStatus,
  SessionPresence,
  StoredMessage,
} from '../mailbox.mts'
import { safeDeleteSync } from '../../fs/safe.mts'

const MAX_MESSAGE_RECORD_BYTES = 32 * 1024
const ACTOR_ID_PATTERN = /^[0-9a-f]{16}$/
const MESSAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /npm_[A-Za-z0-9]{30,}/,
  /AKIA[0-9A-Z]{16}/,
  // Match standard PEM private-key labels, including algorithm-specific forms.
  /-----BEGIN (?:DSA |EC |ENCRYPTED |OPENSSH |RSA )?PRIVATE KEY-----/,
  // Match common secret field names followed by a value.
  /\b(?:access[_-]?token|api[_-]?key|authorization|password|secret)\s*[:=]\s*\S+/i,
]

export interface MailboxEntry {
  readonly id: string
  readonly fromActorId: string
  readonly fromHarness: MailboxContext['harness']
  readonly createdAt: number
  readonly status: MessageStatus
}

export interface CoordinationInboxResult {
  readonly actorId: string
  readonly harness: MailboxContext['harness']
  readonly sessions: ReadonlyArray<{
    readonly actorId: string
    readonly harness: MailboxContext['harness']
    readonly presence: SessionPresence
  }>
  readonly messages: readonly MailboxEntry[]
}

export interface CoordinationReadResult {
  readonly id: string
  readonly status: MessageStatus
  readonly fromActorId: string
  readonly fromHarness: MailboxContext['harness']
  readonly text: string
}

export interface CoordinationAcknowledgeResult {
  readonly id: string
  readonly status: 'acknowledged' | 'expired'
  readonly acknowledged: boolean
}

function fail(message: string): never {
  throw new Error(message)
}

function hasValidMessageIdentity(
  row: Partial<StoredMessage>,
  messageId: string,
): boolean {
  return (
    row.id === messageId &&
    typeof row.fromActorId === 'string' &&
    ACTOR_ID_PATTERN.test(row.fromActorId) &&
    isCoordinationHarness(row.fromHarness) &&
    typeof row.toActorId === 'string' &&
    ACTOR_ID_PATTERN.test(row.toActorId)
  )
}

function hasValidMessageBody(row: Partial<StoredMessage>): boolean {
  return (
    typeof row.text === 'string' &&
    ['pending', 'read', 'acknowledged'].includes(row.status ?? '')
  )
}

function hasValidMessageDates(row: Partial<StoredMessage>): boolean {
  return (
    typeof row.createdAt === 'number' &&
    Number.isSafeInteger(row.createdAt) &&
    typeof row.expiresAt === 'number' &&
    Number.isSafeInteger(row.expiresAt)
  )
}

function validStoredMessage(
  value: unknown,
  messageId: string,
): StoredMessage | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const row = value as Partial<StoredMessage>
  if (
    !hasValidMessageIdentity(row, messageId) ||
    !hasValidMessageBody(row) ||
    !hasValidMessageDates(row)
  ) {
    return undefined
  }
  return row as StoredMessage
}

function messageStatus(message: StoredMessage, now: number): MessageStatus {
  return now >= message.expiresAt ? 'expired' : message.status
}

function persistMessage(root: string, message: StoredMessage): void {
  writeAtomicJson(
    root,
    messagePath(root, message.toActorId, message.id),
    message,
    MAX_MESSAGE_RECORD_BYTES,
  )
}

function containsSecret(text: string): boolean {
  return SECRET_PATTERNS.some(pattern => pattern.test(text))
}

function recipientIsKnown(
  context: MailboxContext,
  actorId: string,
  now: number,
): boolean {
  if (coordinationSessionPresence(context, actorId, { now }) !== 'unknown') {
    return true
  }
  return listActorClaims(claimStoreRoot(context.repoRoot)).some(
    claim => claim.actorId === actorId && claim.identityKind === 'session',
  )
}

function withFileLock<T>(file: string, callback: () => T): T {
  const lockFile = `${file}.lock`
  const waitBuffer = new Int32Array(new SharedArrayBuffer(4))
  const deadline = Date.now() + 10_000
  let descriptor: number | undefined
  while (descriptor === undefined) {
    try {
      descriptor = openSync(
        lockFile,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          (constants.O_NOFOLLOW ?? 0),
        0o600,
      )
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null
          ? Reflect.get(error, 'code')
          : undefined
      if (code !== 'EEXIST') {
        fail('Could not create a coordination update lock.')
      }
      if (Date.now() >= deadline) {
        fail(
          `Coordination record is busy. Fix: inspect ${lockFile}, remove it only when no operation owns it, then retry.`,
        )
      }
      Atomics.wait(waitBuffer, 0, 0, 20)
    }
  }
  const ownedLock = fstatSync(descriptor)
  let callbackFailed = false
  try {
    return callback()
  } catch (error) {
    callbackFailed = true
    throw error
  } finally {
    try {
      closeSync(descriptor)
      const currentLock = lstatSync(lockFile)
      if (
        currentLock.isSymbolicLink() ||
        currentLock.dev !== ownedLock.dev ||
        currentLock.ino !== ownedLock.ino
      ) {
        fail('Coordination update lock changed while held.')
      }
      safeDeleteSync(lockFile)
    } catch {
      if (!callbackFailed) {
        fail('Could not safely remove the coordination update lock.')
      }
    }
  }
}

function readMessage(
  root: string,
  context: MailboxContext,
  messageId: string,
): StoredMessage {
  const directory = inboxDirectory(root, context.actorId)
  ensureSafeDirectory(root, directory)
  const message = validStoredMessage(
    readJsonFile<unknown>(
      messagePath(root, context.actorId, messageId),
      MAX_MESSAGE_RECORD_BYTES,
    ),
    messageId,
  )
  if (!message || message.toActorId !== context.actorId) {
    fail('Message was not found for this session.')
  }
  return message
}

function pruneInbox(root: string, actorId: string, now: number): number {
  const directory = inboxDirectory(root, actorId)
  ensureSafeDirectory(root, directory)
  const names = readdirSync(directory).filter(name => name.endsWith('.json'))
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    const id = name.slice(0, -5)
    if (!MESSAGE_ID_PATTERN.test(id)) {
      fail('Mailbox contains an invalid message filename.')
    }
    const file = path.join(directory, name)
    const message = validStoredMessage(
      readJsonFile<unknown>(file, MAX_MESSAGE_RECORD_BYTES),
      id,
    )
    if (!message || message.toActorId !== actorId) {
      fail('Mailbox contains an invalid message record.')
    }
    withFileLock(file, () => {
      const current = validStoredMessage(
        readJsonFile<unknown>(file, MAX_MESSAGE_RECORD_BYTES),
        id,
      )
      if (
        current &&
        (current.status === 'acknowledged' || now >= current.expiresAt)
      ) {
        safeDeleteSync(file)
      }
    })
  }
  return readdirSync(directory).filter(name => name.endsWith('.json')).length
}

export function sendCoordinationMessage(
  context: MailboxContext,
  toActorId: string,
  text: string,
  options: { readonly now?: number | undefined } = {},
): { readonly id: string; readonly recipientPresence: SessionPresence } {
  const now = options.now ?? Date.now()
  validateContext(context)
  validateActorId(toActorId)
  const body = text.trim()
  if (!body || Buffer.byteLength(body, 'utf8') > MAX_MESSAGE_BYTES) {
    fail('Message must contain 1 to 4096 UTF-8 bytes.')
  }
  if (containsSecret(body)) {
    fail(
      'Message looks like it contains credential material. Remove it before sending.',
    )
  }
  const root = mailboxRoot(context)
  observeCoordinationSession(context, { now })
  if (!recipientIsKnown(context, toActorId, now)) {
    fail(
      'Recipient is unknown. Ask them to use agent_inbox or claim a path first.',
    )
  }
  const directory = inboxDirectory(root, toActorId)
  ensureSafeDirectory(root, directory)
  const id = crypto.randomUUID()
  withFileLock(path.join(directory, '.send'), () => {
    if (pruneInbox(root, toActorId, now) >= MAX_MESSAGE_FILES_PER_INBOX) {
      fail('Recipient inbox is full. Remove or acknowledge old messages first.')
    }
    persistMessage(root, {
      createdAt: now,
      expiresAt: now + MAILBOX_TTL_MS,
      fromActorId: context.actorId,
      fromHarness: context.harness,
      id,
      status: 'pending',
      text: body,
      toActorId,
    })
  })
  return {
    id,
    recipientPresence: coordinationSessionPresence(context, toActorId, {
      now,
    }),
  }
}

export function getCoordinationInbox(
  context: MailboxContext,
  options: { readonly now?: number | undefined } = {},
): CoordinationInboxResult {
  const now = options.now ?? Date.now()
  validateContext(context)
  const root = mailboxRoot(context)
  observeCoordinationSession(context, { now })
  const directory = inboxDirectory(root, context.actorId)
  ensureSafeDirectory(root, directory)
  const names = readdirSync(directory)
    .filter(
      name =>
        MESSAGE_ID_PATTERN.test(name.replace(/\.json$/, '')) &&
        name.endsWith('.json'),
    )
    .toSorted()
  if (names.length > MAX_MESSAGE_FILES_PER_INBOX) {
    fail('Recipient inbox exceeds the supported message limit.')
  }
  const entries: MailboxEntry[] = []
  for (let i = 0, { length } = names; i < length; i += 1) {
    const id = names[i]!.slice(0, -5)
    const row = readJsonFile<unknown>(
      messagePath(root, context.actorId, id),
      MAX_MESSAGE_RECORD_BYTES,
    )
    if (!row) {
      continue
    }
    const message = validStoredMessage(row, id)
    if (!message || message.toActorId !== context.actorId) {
      fail('Mailbox contains an invalid message record.')
    }
    entries.push({
      id,
      fromActorId: message.fromActorId,
      fromHarness: message.fromHarness,
      createdAt: message.createdAt,
      status: messageStatus(message, now),
    })
  }
  const sessions = listObservedCoordinationSessions(context, { now })
  return {
    actorId: context.actorId,
    harness: context.harness,
    sessions,
    messages: entries,
  }
}

export function readCoordinationMessageResult(
  context: MailboxContext,
  messageId: string,
  options: { readonly now?: number | undefined } = {},
): CoordinationReadResult {
  const now = options.now ?? Date.now()
  validateContext(context)
  validateMessageId(messageId)
  const root = mailboxRoot(context)
  observeCoordinationSession(context, { now })
  const file = messagePath(root, context.actorId, messageId)
  ensureSafeDirectory(root, inboxDirectory(root, context.actorId))
  let message: StoredMessage | undefined
  let status: MessageStatus
  withFileLock(file, () => {
    message = readMessage(root, context, messageId)
    status = messageStatus(message, now)
    if (status === 'pending') {
      message = { ...message, readAt: now, status: 'read' }
      persistMessage(root, message)
      status = 'read'
    }
  })
  return {
    id: messageId,
    status: status!,
    fromActorId: message!.fromActorId,
    fromHarness: message!.fromHarness,
    text: message!.text,
  }
}

export function acknowledgeCoordinationMessageResult(
  context: MailboxContext,
  messageId: string,
  options: { readonly now?: number | undefined } = {},
): CoordinationAcknowledgeResult {
  const now = options.now ?? Date.now()
  validateContext(context)
  validateMessageId(messageId)
  const root = mailboxRoot(context)
  observeCoordinationSession(context, { now })
  const file = messagePath(root, context.actorId, messageId)
  ensureSafeDirectory(root, inboxDirectory(root, context.actorId))
  let expired = false
  withFileLock(file, () => {
    const message = readMessage(root, context, messageId)
    if (messageStatus(message, now) === 'expired') {
      expired = true
      return
    }
    if (message.status !== 'acknowledged') {
      persistMessage(root, {
        ...message,
        acknowledgedAt: now,
        status: 'acknowledged',
      })
    }
  })
  if (expired) {
    return { id: messageId, status: 'expired', acknowledged: false }
  }
  return { id: messageId, status: 'acknowledged', acknowledged: true }
}
