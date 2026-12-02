#!/usr/bin/env node
// Claude Code PostToolUse hook — resource-lease-recorder. Writes the ownership
// peer-resource-lease-guard reads. Never blocks.

import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { computeActorId } from '../_shared/active-edits-ledger.mts'
import { defineHook, runHook } from '../_shared/guard.mts'
import { readCommand } from '../_shared/payload.mts'
import {
  LEASE_TTL_MS,
  leaseStoreRoot,
  releaseLease,
  takeLease,
} from '../_shared/resource-lease.mts'

import { resolveRepoRoot } from '../_shared/repo/root.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

const TARGET = String.raw`(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))`

const WORKTREE_ADD = new RegExp(
  String.raw`git\s+worktree\s+add\s+(?:--?[a-zA-Z-]+\s+)*` + TARGET,
)
const WORKTREE_REMOVE = new RegExp(
  String.raw`git\s+worktree\s+remove\s+(?:--force\s+)*` + TARGET,
)

const SEQUENCER_DIRS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD']

export type LeaseAction =
  | {
      readonly kind: 'worktree'
      readonly take: boolean
      readonly target: string
    }
  | undefined

function captured(match: RegExpExecArray): string {
  return match[1] ?? match[2] ?? match[3] ?? ''
}

/**
 * The worktree lease a command implies: taken on add, released on remove.
 */
export function worktreeActionOf(
  command: string,
  cwd: string | undefined,
): LeaseAction {
  const added = WORKTREE_ADD.exec(command)
  if (added) {
    return {
      kind: 'worktree',
      take: true,
      target: expand(captured(added), cwd),
    }
  }
  const removed = WORKTREE_REMOVE.exec(command)
  if (removed) {
    return {
      kind: 'worktree',
      take: false,
      target: expand(captured(removed), cwd),
    }
  }
  return undefined
}

function expand(target: string, cwd: string | undefined): string {
  const home = target.startsWith('~/')
    ? path.join(process.env['HOME'] ?? '', target.slice(2))
    : target
  return path.resolve(cwd ?? resolveRepoRoot(import.meta.dirname), home)
}

/**
 * Whether a sequencer is in flight, which is what a lease on it must track.
 */
export function sequencerInFlight(gitDir: string): boolean {
  for (let i = 0, { length } = SEQUENCER_DIRS; i < length; i += 1) {
    if (existsSync(path.join(gitDir, SEQUENCER_DIRS[i]!))) {
      return true
    }
  }
  return false
}

const check = (payload: ToolCallPayload): GuardResult => {
  const actorId = computeActorId(payload?.transcript_path)
  if (!actorId) {
    return undefined
  }
  const command = readCommand(payload)
  if (!command) {
    return undefined
  }
  const store = leaseStoreRoot(payload?.cwd)
  const action = worktreeActionOf(command, payload?.cwd)
  if (action) {
    if (action.take && existsSync(action.target)) {
      takeLease(store, {
        actorId,
        kind: 'worktree',
        pid: process.pid,
        resource: action.target,
        takenAt: Date.now(),
        ttlMs: LEASE_TTL_MS,
      })
    } else if (!action.take) {
      releaseLease(store, 'worktree', action.target)
    }
  }
  const cwd = payload?.cwd
  if (cwd) {
    const gitDir = path.join(cwd, '.git')
    if (sequencerInFlight(gitDir)) {
      takeLease(store, {
        actorId,
        kind: 'git-sequencer',
        pid: process.pid,
        resource: cwd,
        takenAt: Date.now(),
        ttlMs: LEASE_TTL_MS,
      })
    } else {
      releaseLease(store, 'git-sequencer', cwd)
    }
  }
  return undefined
}

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  matcher: ['Bash'],
  type: 'nudge',
})

/* c8 ignore start - entrypoint guard; exercised via subprocess */
void runHook(hook, import.meta.url)
/* c8 ignore stop */
