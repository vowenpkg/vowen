import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import crypto from 'node:crypto'
import { strictDeleteSync } from '@fleet/lib-stable/fs/strict'
import type { Stats } from 'node:fs'

export const MAX_CLAIM_STORE_BYTES = 16 * 1024 * 1024
export const CLAIM_LOCK_TIMEOUT_MS = 2000

export class ClaimStoreError extends Error {
  readonly code: string

  constructor(code: string, location: string, detail: string, fix: string) {
    super(
      `Claim store unavailable. where: ${location}. saw: ${detail}; wanted a consistent claim store. fix: ${fix}`,
    )
    this.code = code
    this.name = 'ClaimStoreError'
  }
}

export function claimStoreFailure(
  code: string,
  location: string,
  detail: string,
): never {
  throw new ClaimStoreError(
    code,
    location,
    detail,
    'inspect and reconcile the claim store before retrying',
  )
}

export function claimSnapshotPath(root: string): string {
  return path.join(root, 'snapshot.json')
}

export function claimLockPath(root: string): string {
  return path.join(root, '.transaction.lock')
}

export function inspectClaimDirectory(root: string): boolean {
  let exists = true
  const resolved = path.resolve(root)
  let current = resolved
  for (;;) {
    try {
      const stat = lstatSync(current)
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (current === resolved &&
          ((process.getuid && stat.uid !== process.getuid()) ||
            (stat.mode & 0o022) !== 0))
      ) {
        claimStoreFailure('CLAIM_STORE_UNSAFE', current, 'an unsafe directory')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
      exists = false
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return exists
    }
    current = parent
  }
}

export function readClaimBytes(file: string): Buffer | undefined {
  let descriptor: number
  try {
    const info = lstatSync(file)
    if (!info.isFile()) {
      claimStoreFailure('CLAIM_STORE_UNSAFE', file, 'a non-regular record')
    }
    descriptor = openSync(
      file,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    return claimStoreFailure('CLAIM_STORE_UNSAFE', file, 'an unreadable record')
  }
  try {
    const stat = fstatSync(descriptor)
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > MAX_CLAIM_STORE_BYTES ||
      (process.getuid && stat.uid !== process.getuid()) ||
      (stat.mode & 0o022) !== 0
    ) {
      claimStoreFailure(
        'CLAIM_STORE_UNSAFE',
        file,
        'an unsafe or oversized record',
      )
    }
    const bytes = Buffer.alloc(stat.size + 1)
    let size = 0
    while (size < bytes.length) {
      const count = readSync(descriptor, bytes, size, bytes.length - size, size)
      if (count === 0) {
        break
      }
      size += count
    }
    if (size > stat.size) {
      claimStoreFailure(
        'CLAIM_STORE_UNSAFE',
        file,
        'a record changed during inspection',
      )
    }
    return bytes.subarray(0, size)
  } finally {
    closeSync(descriptor)
  }
}

function releaseClaimLock(config: {
  file: string
  descriptor: number
  owner: Stats
  failed: boolean
}): void {
  const { file, descriptor, owner, failed } = config
  try {
    closeSync(descriptor)
    const current = lstatSync(file)
    if (
      current.isSymbolicLink() ||
      current.dev !== owner.dev ||
      current.ino !== owner.ino
    ) {
      claimStoreFailure('CLAIM_STORE_LOCK', file, 'a replaced transaction lock')
    }
    strictDeleteSync(file)
  } catch (error) {
    if (!failed) {
      throw error
    }
  }
}

export function withClaimStoreLock<T>(root: string, callback: () => T): T {
  inspectClaimDirectory(root)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  inspectClaimDirectory(root)
  const file = claimLockPath(root)
  const deadline = Date.now() + CLAIM_LOCK_TIMEOUT_MS
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  let descriptor: number | undefined
  while (descriptor === undefined) {
    try {
      descriptor = openSync(
        file,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          (constants.O_NOFOLLOW ?? 0),
        0o600,
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        claimStoreFailure('CLAIM_STORE_LOCK', file, 'a lock creation failure')
      }
      if (Date.now() >= deadline) {
        throw new ClaimStoreError(
          'CLAIM_STORE_BUSY',
          file,
          'an existing transaction lock',
          'stop or finish the recorded process, inspect the snapshot, remove this lock only after confirming no transaction owns it, then retry',
        )
      }
      Atomics.wait(sleeper, 0, 0, 20)
    }
  }
  const owner = fstatSync(descriptor)
  let failed = false
  try {
    writeFileSync(
      descriptor,
      JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }),
    )
    fsyncSync(descriptor)
    return callback()
  } catch (error) {
    failed = true
    throw error
  } finally {
    releaseClaimLock({ file, descriptor, owner, failed })
  }
}

export function writeClaimSnapshot(root: string, snapshot: unknown): void {
  const file = claimSnapshotPath(root)
  const bytes = JSON.stringify(snapshot)
  if (Buffer.byteLength(bytes) > MAX_CLAIM_STORE_BYTES) {
    claimStoreFailure('CLAIM_STORE_LIMIT', file, 'an oversized snapshot')
  }
  readClaimBytes(file)
  const temporary = path.join(root, `.snapshot-${crypto.randomUUID()}.tmp`)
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
    writeFileSync(descriptor, bytes)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporary, file)
  } catch {
    if (descriptor !== undefined) {
      closeSync(descriptor)
    }
    try {
      strictDeleteSync(temporary)
    } catch {
      // The previous snapshot remains authoritative.
    }
    claimStoreFailure('CLAIM_STORE_WRITE', file, 'a failed atomic replacement')
  }
}
