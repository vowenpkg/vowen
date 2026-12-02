#!/usr/bin/env node
// Claude Code PreToolUse hook — peer-claim-nudge. Notifies when an Edit /
// Write / NotebookEdit targets a path a live peer session holds via claim_paths.

import { readCoordinationIdentity } from '../../../../../../.vowen/scripts/coordination/identity.mts'
import { claimStoreRoot, listActorClaims, ownerOf } from '../_shared/claims.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { readFilePath } from '../_shared/payload.mts'
import { resolveProjectPath } from '../_shared/paths.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

const EDIT_TOOLS = new Set(['Edit', 'NotebookEdit', 'Write'])

export function claimActorId(): string | undefined {
  return readCoordinationIdentity()?.actorId
}

// Pure by design: a test injects `storeRoot` + `selfActorId` directly, no
// live MCP session needed.
export function peerClaimNotice(
  targetPath: string,
  storeRoot: string,
  selfActorId: string | undefined,
  now: number = Date.now(),
): GuardResult {
  const owner = ownerOf(listActorClaims(storeRoot), targetPath, {
    now,
    selfActorId,
  })
  if (!owner || owner.state !== 'held-by-peer') {
    return undefined
  }
  const who = owner.label ?? owner.actorId
  return notify(
    [
      `peer-claim-nudge: ${targetPath} is claimed by ${who}: "${owner.claim.note || 'no note'}".`,
      'Check who_owns/list_claims before proceeding, or use handoff_paths if this work should transfer.',
    ].join('\n'),
  )
}

export const check = (payload: ToolCallPayload): GuardResult => {
  if (!payload.tool_name || !EDIT_TOOLS.has(payload.tool_name)) {
    return undefined
  }
  const filePath = readFilePath(payload)
  if (!filePath) {
    return undefined
  }
  const store = claimStoreRoot(resolveProjectPath(payload.cwd))
  return peerClaimNotice(filePath, store, claimActorId())
}

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'NotebookEdit'],
  type: 'nudge',
})

/* c8 ignore start - entrypoint guard; exercised via subprocess */
void runHook(hook, import.meta.url)
/* c8 ignore stop */
