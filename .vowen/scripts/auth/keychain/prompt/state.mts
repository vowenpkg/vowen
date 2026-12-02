import crypto from 'node:crypto'
import { Buffer } from 'node:buffer'
import {
  chmod,
  constants,
  lstat,
  mkdir,
  open,
  rename,
  unlink,
} from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { setTimeout } from 'node:timers/promises'
import { isPlainObject } from '../../../objects/plain-object.mts'

import { credentialKeychainPromptVowenPath } from '../../../paths/auth.mts'
import { CREDENTIAL_PROMPT_FAILURE } from './protocol.mts'
import type { CredentialPromptCoordinatorOptions } from './protocol.mts'

const IDENTIFIER = /^[a-f0-9-]{36}$/iu
const MAX_OWNER_BYTES = 512
const ELECTION_WAIT_MS = 5000
const ELECTION_RETRY_MS = 25

export interface CredentialPromptCoordinatorOwner {
  readonly pid: number
  readonly flight: string
  readonly activeId?: string | undefined
  readonly uncertain?: boolean | undefined
}

export interface CredentialPromptCoordinatorLease {
  readonly socketPath: string
  readonly coordinator: boolean
  setActive(id: string | undefined): Promise<void>
  markUncertain(id: string): Promise<void>
}

interface CredentialPromptCoordinatorLeaseConfig {
  readonly coordinator: boolean
}

export async function prepareCredentialPromptCoordinator(
  config: CredentialPromptCoordinatorOptions,
  listen: (socketPath: string) => Promise<void>,
): Promise<CredentialPromptCoordinatorLease> {
  const options = { __proto__: null, ...config }
  const socketPath = options.socketPath ?? credentialKeychainPromptVowenPath()
  const directory = path.dirname(socketPath)
  const ownerPath =
    options.metadataPath ?? path.join(directory, 'coordinator.json')
  const electionLockPath = path.join(directory, 'coordinator.lock')
  if (path.dirname(path.resolve(ownerPath)) !== path.resolve(directory)) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  await ensurePrivatePromptDirectory(directory, socketPath)
  const election = await acquireCoordinatorElectionLock(electionLockPath)
  try {
    const attached = await inspectCredentialPromptCoordinator(
      socketPath,
      ownerPath,
    )
    if (attached) {
      return attached
    }
    return await startCredentialPromptCoordinator(socketPath, ownerPath, listen)
  } finally {
    await election.close()
    // This is the exclusive election lock created in the private IPC directory.
    // oxlint-disable-next-line vowen/prefer-safe-delete -- exact lock.
    await unlink(electionLockPath).catch(() => undefined)
  }
}

async function inspectCredentialPromptCoordinator(
  socketPath: string,
  ownerPath: string,
): Promise<CredentialPromptCoordinatorLease | undefined> {
  const hasVowen = await hasCoordinatorNode(socketPath)
  if (hasVowen && (await canConnectToCoordinator(socketPath))) {
    return createCredentialPromptLease(
      socketPath,
      ownerPath,
      { pid: 1, flight: crypto.randomUUID() },
      { coordinator: false },
    )
  }
  const existingOwner = await readCoordinatorOwner(ownerPath)
  if (
    existingOwner?.activeId !== undefined ||
    existingOwner?.uncertain === true ||
    (hasVowen &&
      existingOwner !== undefined &&
      isProcessAlive(existingOwner.pid))
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  if (hasVowen) {
    await secureCredentialPromptVowen(socketPath)
    if (await canConnectToCoordinator(socketPath)) {
      throw new Error(CREDENTIAL_PROMPT_FAILURE)
    }
    // The node was verified as a socket inside the private IPC directory.
    // oxlint-disable-next-line vowen/prefer-safe-delete -- exact socket.
    await unlink(socketPath)
  }
  if (existingOwner) {
    await assertCoordinatorOwnerUnchanged(ownerPath, existingOwner)
    // The owner record was validated as a private regular file above.
    // oxlint-disable-next-line vowen/prefer-safe-delete -- exact record.
    await unlink(ownerPath)
  }
  return undefined
}

async function startCredentialPromptCoordinator(
  socketPath: string,
  ownerPath: string,
  listen: (socketPath: string) => Promise<void>,
): Promise<CredentialPromptCoordinatorLease> {
  try {
    await listen(socketPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new Error(CREDENTIAL_PROMPT_FAILURE)
    }
    throw error
  }
  const owner = await publishCoordinatorOwner(ownerPath, undefined)
  await secureCredentialPromptVowen(socketPath)
  return createCredentialPromptLease(socketPath, ownerPath, owner, {
    coordinator: true,
  })
}

async function ensurePrivatePromptDirectory(
  directory: string,
  socketPath: string,
): Promise<void> {
  await mkdir(directory, { mode: 0o700, recursive: true })
  const stats = await lstat(directory)
  if (
    !stats.isDirectory() ||
    stats.isSymbolicLink() ||
    !isCurrentUser(stats.uid)
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  if ((stats.mode & 0o077) !== 0) {
    await chmod(directory, 0o700)
  }
  const verified = await lstat(directory)
  if (
    !verified.isDirectory() ||
    verified.isSymbolicLink() ||
    !isCurrentUser(verified.uid) ||
    (verified.mode & 0o077) !== 0 ||
    Buffer.byteLength(socketPath, 'utf8') > 100
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
}

async function secureCredentialPromptVowen(socketPath: string): Promise<void> {
  const stats = await lstat(socketPath)
  if (!stats.isSocket() || stats.isSymbolicLink() || !isCurrentUser(stats.uid)) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  if ((stats.mode & 0o077) !== 0) {
    await chmod(socketPath, 0o600)
  }
  const verified = await lstat(socketPath)
  if (
    !verified.isSocket() ||
    verified.isSymbolicLink() ||
    !isCurrentUser(verified.uid) ||
    (verified.mode & 0o077) !== 0
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
}

async function canConnectToCoordinator(socketPath: string): Promise<boolean> {
  await secureCredentialPromptVowen(socketPath)
  return await new Promise(resolve => {
    const socket = net.createConnection(socketPath)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

async function publishCoordinatorOwner(
  ownerPath: string,
  activeId: string | undefined,
): Promise<CredentialPromptCoordinatorOwner> {
  const owner: CredentialPromptCoordinatorOwner = {
    pid: process.pid,
    flight: crypto.randomUUID(),
    ...(activeId === undefined ? {} : { activeId }),
  }
  await writeCoordinatorOwner(ownerPath, owner)
  return owner
}

async function writeCoordinatorOwner(
  ownerPath: string,
  owner: CredentialPromptCoordinatorOwner,
): Promise<void> {
  const temporaryPath = `${ownerPath}.${crypto.randomUUID()}.tmp`
  const flags =
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_WRONLY |
    (constants.O_NOFOLLOW ?? 0)
  try {
    const handle = await open(temporaryPath, flags, 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(owner)}\n`, { encoding: 'utf8' })
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporaryPath, ownerPath)
  } catch (error) {
    // This is a generated temporary file in the private IPC directory.
    // oxlint-disable-next-line vowen/prefer-safe-delete -- exact record.
    await unlink(temporaryPath).catch(() => undefined)
    throw error
  }
}

async function readCoordinatorOwner(
  ownerPath: string,
): Promise<CredentialPromptCoordinatorOwner | undefined> {
  const stats = await lstat(ownerPath).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (!stats) {
    return undefined
  }
  if (
    !stats.isFile() ||
    stats.isSymbolicLink() ||
    !isCurrentUser(stats.uid) ||
    (stats.mode & 0o077) !== 0 ||
    stats.size > MAX_OWNER_BYTES
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  const handle = await open(
    ownerPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  )
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || !isCurrentUser(opened.uid)) {
      throw new Error(CREDENTIAL_PROMPT_FAILURE)
    }
    return parseCoordinatorOwner(await handle.readFile({ encoding: 'utf8' }))
  } finally {
    await handle.close()
  }
}

function parseCoordinatorOwner(
  value: string,
): CredentialPromptCoordinatorOwner {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  if (
    !isPlainObject(parsed) ||
    !hasValidCoordinatorIdentity(parsed) ||
    !hasValidCoordinatorActiveId(parsed) ||
    !hasValidCoordinatorUncertainty(parsed)
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  return {
    pid: parsed['pid'],
    flight: parsed['flight'],
    ...(typeof parsed['activeId'] === 'string'
      ? { activeId: parsed['activeId'] }
      : {}),
    ...(parsed['uncertain'] === true ? { uncertain: true } : {}),
  }
}

function hasValidCoordinatorIdentity(parsed: Record<string, unknown>): boolean {
  const pid = parsed['pid']
  const flight = parsed['flight']
  return (
    typeof pid === 'number' &&
    Number.isInteger(pid) &&
    pid >= 1 &&
    typeof flight === 'string' &&
    IDENTIFIER.test(flight)
  )
}

function hasValidCoordinatorActiveId(parsed: Record<string, unknown>): boolean {
  if (!Object.hasOwn(parsed, 'activeId') || parsed['activeId'] === undefined) {
    return true
  }
  const activeId = parsed['activeId']
  return typeof activeId === 'string' && IDENTIFIER.test(activeId)
}

function hasValidCoordinatorUncertainty(
  parsed: Record<string, unknown>,
): boolean {
  return (
    !Object.hasOwn(parsed, 'uncertain') ||
    typeof parsed['uncertain'] === 'boolean'
  )
}

async function acquireCoordinatorElectionLock(lockPath: string) {
  const deadline = Date.now() + ELECTION_WAIT_MS
  for (;;) {
    try {
      const handle = await open(lockPath, 'wx', 0o600)
      try {
        await handle.writeFile(
          `${JSON.stringify({ pid: process.pid, flight: crypto.randomUUID() })}\n`,
        )
      } catch (error) {
        await handle.close()
        // This lock path was created exclusively by this process.
        // oxlint-disable-next-line vowen/prefer-safe-delete -- exact lock.
        await unlink(lockPath).catch(() => undefined)
        throw error
      }
      return handle
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        Date.now() >= deadline
      ) {
        throw new Error(CREDENTIAL_PROMPT_FAILURE)
      }
      await setTimeout(ELECTION_RETRY_MS)
    }
  }
}

// lstat must see dangling symlinks so the caller fails closed instead of treating them as absent.
// oxlint-disable-next-line vowen/prefer-exists-sync -- detect symlinks.
async function hasCoordinatorNode(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

async function assertCoordinatorOwnerUnchanged(
  ownerPath: string,
  expected: CredentialPromptCoordinatorOwner,
): Promise<void> {
  const current = await readCoordinatorOwner(ownerPath)
  if (
    !current ||
    current.pid !== expected.pid ||
    current.flight !== expected.flight ||
    current.activeId !== expected.activeId ||
    current.uncertain !== expected.uncertain
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
}

function isCurrentUser(uid: number): boolean {
  return process.getuid === undefined || uid === process.getuid()
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function createCredentialPromptLease(
  socketPath: string,
  ownerPath: string,
  initialOwner: CredentialPromptCoordinatorOwner,
  config: CredentialPromptCoordinatorLeaseConfig,
): CredentialPromptCoordinatorLease {
  let owner = initialOwner
  let writes = Promise.resolve()
  return {
    socketPath,
    coordinator: config.coordinator,
    setActive(id) {
      if (!config.coordinator) {
        return Promise.reject(new Error(CREDENTIAL_PROMPT_FAILURE))
      }
      writes = writes
        .catch(() => undefined)
        .then(async () => {
          const nextOwner: CredentialPromptCoordinatorOwner = {
            pid: owner.pid,
            flight: owner.flight,
            ...(id === undefined ? {} : { activeId: id }),
          }
          await writeCoordinatorOwner(ownerPath, nextOwner)
          owner = nextOwner
        })
      return writes
    },
    markUncertain(id) {
      if (!config.coordinator) {
        return Promise.reject(new Error(CREDENTIAL_PROMPT_FAILURE))
      }
      writes = writes
        .catch(() => undefined)
        .then(async () => {
          const nextOwner: CredentialPromptCoordinatorOwner = {
            pid: owner.pid,
            flight: owner.flight,
            activeId: id,
            uncertain: true,
          }
          await writeCoordinatorOwner(ownerPath, nextOwner)
          owner = nextOwner
        })
      return writes
    },
  }
}
