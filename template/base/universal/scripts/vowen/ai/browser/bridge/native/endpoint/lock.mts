import { lstat, mkdir, rmdir } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from '../../../../../paths/normalize.mts'

const BROWSER_BRIDGE_ENDPOINT_LOCK_RETRIES = 20
const BROWSER_BRIDGE_ENDPOINT_LOCK_DELAY_MS = 25

export async function withBrowserBridgeEndpointLock<T>(
  endpoint: string,
  operation: () => Promise<T>,
): Promise<T> {
  const directoryPath = path.dirname(endpoint)
  const directory = await lstat(directoryPath)
  assertBrowserBridgeEndpointDirectory(directory)
  const lockPath = `${endpoint}.lock`
  await acquireBrowserBridgeEndpointLock(lockPath)
  const lockIdentity = await lstat(lockPath)
  let result: T
  try {
    const currentDirectory = await lstat(directoryPath)
    assertBrowserBridgeEndpointDirectoryIdentity(currentDirectory, directory)
    const currentLock = await lstat(lockPath)
    assertBrowserBridgeEndpointLockIdentity(currentLock, lockIdentity)
    result = await operation()
  } catch (error) {
    await releaseBrowserBridgeEndpointLock(
      lockPath,
      directoryPath,
      directory,
      lockIdentity,
    )
    throw error
  }
  await releaseBrowserBridgeEndpointLock(
    lockPath,
    directoryPath,
    directory,
    lockIdentity,
  )
  return result
}

async function acquireBrowserBridgeEndpointLock(
  lockPath: string,
): Promise<void> {
  let lockError: unknown
  for (
    let attempt = 0;
    attempt < BROWSER_BRIDGE_ENDPOINT_LOCK_RETRIES;
    attempt += 1
  ) {
    try {
      await mkdir(lockPath, { mode: 0o700 })
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
      lockError = error
      if (attempt + 1 < BROWSER_BRIDGE_ENDPOINT_LOCK_RETRIES) {
        await delay(BROWSER_BRIDGE_ENDPOINT_LOCK_DELAY_MS)
      }
    }
  }
  throw Object.assign(
    new Error('Browser endpoint is locked.', { cause: lockError }),
    { code: 'EEXIST', syscall: 'mkdir' },
  )
}

function assertBrowserBridgeEndpointDirectory(directory: Stats): void {
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid?.() ||
    (directory.mode & 0o777) !== 0o700
  ) {
    throw new Error(
      'Browser endpoint directory is unsafe. Where: native host runtime. Saw an unowned or non-private directory; wanted an owned 0700 directory. Fix: repair runtime directory permissions.',
    )
  }
}

function assertBrowserBridgeEndpointDirectoryIdentity(
  current: Stats,
  expected: Stats,
): void {
  if (
    !current.isDirectory() ||
    current.uid !== expected.uid ||
    (current.mode & 0o777) !== 0o700 ||
    current.dev !== expected.dev ||
    current.ino !== expected.ino
  ) {
    throw new Error(
      'Browser endpoint directory changed. Where: native endpoint lock. Saw a replaced or unsafe directory; wanted the verified directory. Fix: retry after runtime maintenance completes.',
    )
  }
}

function assertBrowserBridgeEndpointLockIdentity(
  current: Stats,
  expected: Stats,
): void {
  if (
    !current.isDirectory() ||
    current.uid !== process.getuid?.() ||
    (current.mode & 0o777) !== 0o700 ||
    current.dev !== expected.dev ||
    current.ino !== expected.ino
  ) {
    throw new Error(
      'Browser endpoint lock changed. Where: native endpoint lock. Saw a replaced or unowned lock; wanted the acquired lock directory. Fix: retry after runtime maintenance completes.',
    )
  }
}

async function releaseBrowserBridgeEndpointLock(
  lockPath: string,
  directoryPath: string,
  directory: Stats,
  lockIdentity: Stats,
): Promise<void> {
  try {
    if (
      await browserBridgeEndpointLockDirectoryMatches(directoryPath, directory)
    ) {
      const currentLock = await lstat(lockPath)
      if (browserBridgeEndpointLockIdentityMatches(currentLock, lockIdentity)) {
        await rmdir(lockPath)
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
}

function browserBridgeEndpointLockIdentityMatches(
  current: Stats,
  expected: Stats,
): boolean {
  return (
    current.isDirectory() &&
    current.uid === process.getuid?.() &&
    (current.mode & 0o777) === 0o700 &&
    current.dev === expected.dev &&
    current.ino === expected.ino
  )
}

async function browserBridgeEndpointLockDirectoryMatches(
  directoryPath: string,
  expected: Stats,
): Promise<boolean> {
  const current = await lstat(directoryPath).catch(() => undefined)
  return (
    current?.isDirectory() === true &&
    current.uid === process.getuid?.() &&
    (current.mode & 0o777) === 0o700 &&
    current.dev === expected.dev &&
    current.ino === expected.ino
  )
}

export function browserBridgeEndpointRecoveryPath(endpoint: string): string {
  const normalizedEndpoint = normalizePath(endpoint)
  const name = path.basename(normalizedEndpoint)
  if (
    !path.isAbsolute(normalizedEndpoint) ||
    normalizedEndpoint !== endpoint ||
    path.resolve(normalizedEndpoint) !== normalizedEndpoint ||
    !/^[a-z\d][a-z\d.-]*\.sock$/iu.test(name)
  ) {
    throw new Error(
      'Browser endpoint name is unsafe. Where: native endpoint recovery. Saw an unexpected path; wanted a socket basename. Fix: use a generated browser bridge endpoint.',
    )
  }
  return path.join(path.dirname(normalizedEndpoint), `${name}.recovery.json`)
}
