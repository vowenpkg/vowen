#!/usr/bin/env node
// Claude Code PreToolUse hook — peer-resource-lease-guard. Refuses to destroy
// a worktree or drive a git sequencer a live peer session holds.

import path from 'node:path'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import {
  leaseCovering,
  leaseState,
  leaseStoreRoot,
  listLeases,
} from '../_shared/resource-lease.mts'
import { computeActorId } from '../_shared/active-edits-ledger.mts'
import { readHumanUserText } from '../_shared/transcript.mts'
import { resolveRepoRoot } from '../_shared/repo-root.mts'
import { verdictLine } from '../_shared/verdict.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { LeaseKind } from '../_shared/resource-lease.mts'

const OPERATOR_TURN_WINDOW = 6

export interface LeaseTarget {
  readonly kind: LeaseKind
  readonly target: string
}

// A quoted target may contain spaces, so the unquoted run is the last arm.
const TARGET = String.raw`(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))`

const RM_RF = new RegExp(
  String.raw`(?:^|[;&|]\s*)rm\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+` +
    TARGET,
)
const WORKTREE_REMOVE = new RegExp(
  String.raw`git\s+worktree\s+remove\s+(?:--force\s+)*` + TARGET,
)
const SEQUENCER_DRIVE = /git\s+rebase\s+--(?:abort|continue|skip)\b/

/**
 * The leased resource a command would destroy, when it would destroy one.
 */
export function leaseTargetOf(
  command: string,
  cwd: string | undefined,
): LeaseTarget | undefined {
  const worktree = WORKTREE_REMOVE.exec(command)
  if (worktree) {
    return { kind: 'worktree', target: resolve(captured(worktree), cwd) }
  }
  const removal = RM_RF.exec(command)
  if (removal) {
    return { kind: 'worktree', target: resolve(captured(removal), cwd) }
  }
  if (SEQUENCER_DRIVE.test(command)) {
    return { kind: 'git-sequencer', target: resolve('.', cwd) }
  }
  return undefined
}

// The three TARGET arms are mutually exclusive; exactly one carries the value.
function captured(match: RegExpExecArray): string {
  return match[1] ?? match[2] ?? match[3] ?? ''
}

function resolve(target: string, cwd: string | undefined): string {
  const expanded = target.startsWith('~/')
    ? path.join(process.env['HOME'] ?? '', target.slice(2))
    : target
  return path.resolve(cwd ?? resolveRepoRoot(import.meta.dirname), expanded)
}

export function formatBlock(
  kind: LeaseKind,
  target: string,
  actorId: string,
): string {
  const what =
    kind === 'worktree'
      ? `would delete a worktree session ${actorId} is using`
      : `would drive a git sequencer session ${actorId} started`
  return (
    [
      verdictLine('block', 'peer-resource-lease-guard', `this ${what}.`),
      `  ${target}`,
      'fix: ask that session to finish, or work somewhere it does not hold. A process running in there dies as ENOENT with no other trace.',
    ].join('\n') + '\n'
  )
}

export const check = bashGuard(
  (command: string, payload: ToolCallPayload): GuardResult => {
    const found = leaseTargetOf(command, payload?.cwd)
    if (!found) {
      return undefined
    }
    const store = leaseStoreRoot(payload?.cwd)
    const lease = leaseCovering(listLeases(store), found.kind, found.target)
    if (!lease) {
      return undefined
    }
    const state = leaseState(lease, {
      now: Date.now(),
      selfActorId: computeActorId(payload?.transcript_path),
    })
    if (state !== 'held-by-peer') {
      return undefined
    }
    const turns = readHumanUserText(
      payload?.transcript_path,
      OPERATOR_TURN_WINDOW,
    )
    if (turns.includes(path.basename(found.target))) {
      return undefined
    }
    return block(formatBlock(found.kind, found.target, lease.actorId))
  },
)

export const hook = defineHook({
  bypass: ['peer-resource-lease'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

/* c8 ignore start - entrypoint guard; exercised via subprocess */
void runHook(hook, import.meta.url)
/* c8 ignore stop */
