import crypto from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import process from 'node:process'
import path from 'node:path'

import { withAdminPushLockMutation } from '../../../state/db.mts'
import { safeDeleteSync } from '../../../fs/safe.mts'

export interface AdminPushLockOwner {
  host: string
  pid: number
  token: string
}

export interface AdminPushLockOptions {
  host?: string | undefined
  isProcessAlive?: ((pid: number) => boolean) | undefined
  pid?: number | undefined
  token?: string | undefined
  withMutation?: (<T>(operation: () => T) => T) | undefined
}

export interface AdminPushLock {
  release(): void
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ESRCH'
    ) {
      return false
    }
    return true
  }
}

function readLockOwner(lockPath: string): AdminPushLockOwner | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(lockPath, 'utf8'))
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined
    }
    const owner = parsed as Record<string, unknown>
    if (
      typeof owner['host'] !== 'string' ||
      typeof owner['pid'] !== 'number' ||
      typeof owner['token'] !== 'string'
    ) {
      return undefined
    }
    return {
      host: owner['host'],
      pid: owner['pid'],
      token: owner['token'],
    }
  } catch {
    return undefined
  }
}

function mayReclaimOwner(
  owner: AdminPushLockOwner | undefined,
  currentHost: string,
  isAlive: (pid: number) => boolean,
): boolean {
  return (
    owner !== undefined && owner.host === currentHost && !isAlive(owner.pid)
  )
}

function removeStaleLock(
  lockPath: string,
  owner: AdminPushLockOwner | undefined,
  currentHost: string,
  isAlive: (pid: number) => boolean,
): boolean {
  if (owner === undefined || !mayReclaimOwner(owner, currentHost, isAlive)) {
    return false
  }
  const current = readLockOwner(lockPath)
  if (current?.token !== owner.token) {
    return false
  }
  try {
    safeDeleteSync(lockPath, { allowedDirs: [path.dirname(lockPath)] })
    return true
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return true
    }
    throw error
  }
}

function formatLockOwner(owner: AdminPushLockOwner | undefined): string {
  if (!owner) {
    return 'owner is unreadable'
  }
  return `owner pid ${owner.pid} on ${owner.host}`
}

export function acquireAdminPushLock(
  lockPath: string,
  options?: AdminPushLockOptions | undefined,
): AdminPushLock {
  const opts = { __proto__: null, ...options } as AdminPushLockOptions
  const host = opts.host ?? os.hostname()
  const pid = opts.pid ?? process.pid
  const token = opts.token ?? crypto.randomUUID()
  const withMutation = opts.withMutation ?? withAdminPushLockMutation
  const owner: AdminPushLockOwner = { host, pid, token }
  const parent = path.dirname(lockPath)
  mkdirSync(parent, { mode: 0o700, recursive: true })
  const temporary = `${lockPath}.${token}.tmp`
  writeFileSync(temporary, `${JSON.stringify(owner)}\n`, {
    flag: 'wx',
    mode: 0o600,
  })
  try {
    return withMutation(() => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          linkSync(temporary, lockPath)
          return {
            release(): void {
              withMutation(() => {
                const current = readLockOwner(lockPath)
                if (current?.token !== token) {
                  throw new Error(
                    `Admin push lock ownership changed. Where: ${lockPath}. Saw: ${formatLockOwner(current)}. Fix: preserve the lock and inspect the concurrent process before another push.`,
                  )
                }
                safeDeleteSync(lockPath, {
                  allowedDirs: [path.dirname(lockPath)],
                })
              })
            },
          }
        } catch (error) {
          if (
            typeof error !== 'object' ||
            error === null ||
            !('code' in error) ||
            error.code !== 'EEXIST'
          ) {
            throw error
          }
          const existing = readLockOwner(lockPath)
          if (
            !removeStaleLock(
              lockPath,
              existing,
              host,
              opts.isProcessAlive ?? processIsAlive,
            )
          ) {
            throw new Error(
              `Another admin push owns the local lock. Where: ${lockPath}. Saw: ${formatLockOwner(existing)}. Fix: wait for that command to finish; unreadable or remote owners require operator recovery.`,
            )
          }
        }
      }
      throw new Error(
        `Could not acquire the local admin push lock. Where: ${lockPath}. Saw: repeated lock contention. Fix: retry after the other command exits.`,
      )
    })
  } finally {
    safeDeleteSync(temporary, { allowedDirs: [path.dirname(temporary)] })
  }
}
