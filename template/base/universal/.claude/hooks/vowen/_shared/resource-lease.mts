/*
 * @file Leases for what a session owns that is not a file: a worktree, an
 *   in-flight git sequencer. Fails open on every error, like the ledger.
 */

import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

import { resolveRepoRoot } from './repo-root.mts'

const STORE_NAME = 'socket-leases'

// Outlives a full test sweep; expires within the hour so a crashed session
// stops protecting a worktree nobody is using.
export const LEASE_TTL_MS = 60 * 60 * 1000

export type LeaseKind = 'git-sequencer' | 'worktree' | 'repo-write'

export interface ResourceLease {
  readonly actorId: string
  readonly kind: LeaseKind
  readonly pid?: number | undefined
  readonly resource: string
  readonly takenAt: number
  readonly ttlMs: number
}

// `abandoned` still names its owner, so a stuck resource is attributable.
export type LeaseState = 'abandoned' | 'free' | 'held-by-peer' | 'held-by-self'

export function leaseStoreRoot(projectDir: string | undefined): string {
  if (projectDir) {
    return path.join(resolveRepoRoot(projectDir), '.cache', 'keel', STORE_NAME)
  }
  const tmp =
    process.env['TMPDIR'] ?? process.env['TMP'] ?? process.env['TEMP'] ?? '/tmp'
  return path.join(tmp, STORE_NAME)
}

// Hashed so a path with slashes is one flat filename.
export function leaseKeyFor(kind: LeaseKind, resource: string): string {
  return crypto
    .createHash('sha256')
    .update(`${kind} ${path.resolve(resource)}`)
    .digest('hex')
    .slice(0, 16)
}

export function leaseFilePath(
  storeRoot: string,
  kind: LeaseKind,
  resource: string,
): string {
  return path.join(storeRoot, `${leaseKeyFor(kind, resource)}.json`)
}

export interface LeaseStateConfig {
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
  readonly now: number
  readonly selfActorId: string | undefined
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function leaseState(
  lease: ResourceLease | undefined,
  config: LeaseStateConfig,
): LeaseState {
  if (!lease) {
    return 'free'
  }
  const cfg = { __proto__: null, ...config } as LeaseStateConfig
  if (cfg.selfActorId && lease.actorId === cfg.selfActorId) {
    return 'held-by-self'
  }
  if (cfg.now - lease.takenAt > lease.ttlMs) {
    return 'abandoned'
  }
  if (typeof lease.pid === 'number') {
    return (cfg.isPidAlive ?? pidAlive)(lease.pid)
      ? 'held-by-peer'
      : 'abandoned'
  }
  return 'held-by-peer'
}

export function readLease(file: string): ResourceLease | undefined {
  if (!existsSync(file)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ResourceLease
    return typeof parsed?.actorId === 'string' &&
      typeof parsed.takenAt === 'number'
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

export function takeLease(storeRoot: string, lease: ResourceLease): boolean {
  try {
    mkdirSync(storeRoot, { recursive: true })
    writeFileSync(
      leaseFilePath(storeRoot, lease.kind, lease.resource),
      JSON.stringify(lease),
      'utf8',
    )
    return true
  } catch {
    return false
  }
}

export function releaseLease(
  storeRoot: string,
  kind: LeaseKind,
  resource: string,
): boolean {
  try {
    safeDeleteSync(leaseFilePath(storeRoot, kind, resource))
    return true
  } catch {
    return false
  }
}

export function lookupLease(
  storeRoot: string,
  kind: LeaseKind,
  resource: string,
): ResourceLease | undefined {
  return readLease(leaseFilePath(storeRoot, kind, resource))
}

export function listLeases(storeRoot: string): ResourceLease[] {
  let names: string[]
  try {
    names = readdirSync(storeRoot)
  } catch {
    return []
  }
  const out: ResourceLease[] = []
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (!name.endsWith('.json')) {
      continue
    }
    const lease = readLease(path.join(storeRoot, name))
    if (lease) {
      out.push(lease)
    }
  }
  return out
}

// A lease on an ancestor covers everything beneath it: deleting a worktree's
// subdirectory destroys the worktree as surely as deleting its root.
export function leaseCovering(
  leases: readonly ResourceLease[],
  kind: LeaseKind,
  target: string,
): ResourceLease | undefined {
  const abs = path.resolve(target)
  for (let i = 0, { length } = leases; i < length; i += 1) {
    const lease = leases[i]!
    if (lease.kind !== kind) {
      continue
    }
    const owned = path.resolve(lease.resource)
    if (abs === owned || abs.startsWith(`${owned}${path.sep}`)) {
      return lease
    }
  }
  return undefined
}
