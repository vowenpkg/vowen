/**
 * @file The claim and handoff operations the vowen MCP exposes. Formatting
 *   lives here so `mcp/vowen/run.mts` stays a dispatch table.
 */

import path from 'node:path'

import {
  addClaims,
  claimConflicts,
  claimStoreRoot,
  handoffClaims,
  listActorClaims,
  mutateClaimStore,
  ownerOf,
  removeClaims,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'

import type { ClaimStateConfig } from '../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import {
  coordinationActorLabel,
  mailboxRoot,
  observedSession,
  sendCoordinationMessage,
} from './mailbox.mts'
import type { CoordinationHarness } from './identity.mts'

export interface ClaimContext {
  readonly actorId: string | undefined
  readonly harness?: CoordinationHarness | undefined
  readonly label?: string | undefined
  readonly projectDir?: string | undefined
}

export interface ClaimHandoffResult {
  readonly ok: boolean
  readonly status:
    | 'transferred'
    | 'missing-identity'
    | 'invalid-recipient'
    | 'same-session'
    | 'empty-request'
    | 'unknown-recipient'
    | 'unowned-paths'
  readonly toActorId: string
  readonly requested: readonly string[]
  readonly moved: readonly string[]
  readonly unmet: readonly string[]
  readonly notification: {
    readonly status: 'not-sent' | 'queued' | 'failed'
    readonly messageId?: string | undefined
  }
  readonly message: string
}

function storeFor(context: ClaimContext): string {
  return claimStoreRoot(context.projectDir)
}

function stateConfig(actorId: string | undefined): ClaimStateConfig {
  return { now: Date.now(), selfActorId: actorId }
}

function missingIdentity(): string {
  return [
    'Cannot change path claims without a session identity.',
    '  Where: coordination claim context.',
    '  Saw: no harness and session ID; wanted one stable caller identity.',
    '  Fix: pass --harness <name> --session <id>, or expose a native session ID.',
  ].join('\n')
}

function hasIdentity(context: ClaimContext): context is ClaimContext & {
  readonly actorId: string
  readonly harness: CoordinationHarness
} {
  return Boolean(
    context.actorId &&
    /^[0-9a-f]{16}$/.test(context.actorId) &&
    context.harness,
  )
}

export function claimPaths(
  context: ClaimContext,
  paths: readonly string[],
  note: string,
): string {
  if (!paths.length) {
    return 'No paths given, so nothing was claimed.'
  }
  if (!hasIdentity(context)) {
    return missingIdentity()
  }
  const store = storeFor(context)
  return mutateClaimStore(store, actors => {
    const config = stateConfig(context.actorId)
    const all = [...actors.values()]
    const conflicts: string[] = []
    for (const target of paths) {
      for (const owner of claimConflicts(all, target, config)) {
        conflicts.push(
          `  ${target} overlaps ${owner.claim.path}, held by ${owner.label ?? owner.actorId}: ${owner.claim.note || 'no note'}`,
        )
      }
    }
    if (conflicts.length) {
      return [
        'Refused: a live peer already holds one or more of these.',
        ...conflicts,
        'Ask them to hand it over with handoff_paths, or claim a narrower path.',
      ].join('\n')
    }
    actors.set(
      context.actorId,
      addClaims(actors.get(context.actorId), {
        actorId: context.actorId,
        harness: context.harness,
        label: context.label,
        note,
        paths,
      }),
    )
    return `Claimed ${paths.length} path(s). Peers asking who_owns them now see you.`
  })
}

export function releasePaths(
  context: ClaimContext,
  paths: readonly string[],
): string {
  if (!hasIdentity(context)) {
    return missingIdentity()
  }
  const store = storeFor(context)
  return mutateClaimStore(store, actors => {
    const existing = actors.get(context.actorId)
    if (!existing) {
      return 'You hold no claims, so nothing was released.'
    }
    const next = removeClaims(existing, paths)
    if (next?.claims.length) {
      actors.set(context.actorId, next)
    } else {
      actors.delete(context.actorId)
    }
    const freed = existing.claims.length - (next?.claims.length ?? 0)
    return `Released ${freed} path(s); you still hold ${next?.claims.length ?? 0}.`
  })
}

export function handoffPaths(
  context: ClaimContext,
  toActorId: string,
  paths: readonly string[],
  note: string,
): ClaimHandoffResult {
  const requested = [...new Set(paths.map(target => path.resolve(target)))]
  const refused = {
    ok: false,
    toActorId,
    requested,
    moved: [],
    unmet: requested,
    notification: { status: 'not-sent' as const },
  }
  if (!hasIdentity(context)) {
    return {
      ...refused,
      status: 'missing-identity',
      message: missingIdentity(),
    }
  }
  if (!/^[0-9a-f]{16}$/.test(toActorId)) {
    return {
      ...refused,
      status: 'invalid-recipient',
      message:
        'Invalid recipient actor ID. Use an ID shown by who_owns or list_claims.',
    }
  }
  if (toActorId === context.actorId) {
    return {
      ...refused,
      status: 'same-session',
      message:
        'No paths moved: the recipient is the same session that currently holds them.',
    }
  }
  if (!requested.length) {
    return {
      ...refused,
      status: 'empty-request',
      message: 'No paths given, so no handoff occurred.',
    }
  }
  const recipientSession = context.projectDir
    ? observedSession(
        mailboxRoot({
          actorId: context.actorId,
          harness: context.harness,
          repoRoot: context.projectDir,
        }),
        toActorId,
      )
    : undefined
  const store = storeFor(context)
  const result = mutateClaimStore(store, (actors): ClaimHandoffResult => {
    const recipient = actors.get(toActorId)
    const recipientHarness = recipientSession?.harness ?? recipient?.harness
    if (!recipientHarness) {
      return {
        ...refused,
        status: 'unknown-recipient',
        message:
          'Recipient session is unknown. Ask them to register with agent_inbox or coordination:mail inbox, then use their actor ID.',
      }
    }
    const handoff = handoffClaims(actors.get(context.actorId), recipient, {
      harness: recipientHarness,
      note,
      paths: requested,
      toActorId,
    })
    const moved = new Set(handoff.moved)
    const unmet = requested.filter(target => !moved.has(target))
    if (unmet.length) {
      return {
        ...refused,
        status: 'unowned-paths',
        unmet,
        message:
          'Nothing moved: you do not hold every requested path. Claim or select the exact held paths before retrying.',
      }
    }
    if (handoff.from?.claims.length) {
      actors.set(context.actorId, handoff.from)
    } else {
      actors.delete(context.actorId)
    }
    actors.set(toActorId, handoff.to)
    return {
      ...refused,
      ok: true,
      status: 'transferred',
      moved: handoff.moved,
      unmet: [],
      message: `Handed ${handoff.moved.length} path(s) to ${toActorId}:`,
    }
  })
  if (!result.ok) {
    return result
  }
  const lines = result.moved.map(p => `  ${p}`)
  let notification: string
  let notificationId: string | undefined
  if (!context.harness || !context.projectDir) {
    notification = [
      'Handoff completed, but the mailbox notification could not be queued.',
      `  Recovery: notify actor ${toActorId} through an approved channel and ask them to check their claims.`,
    ].join('\n')
  } else {
    try {
      const message = sendCoordinationMessage(
        {
          actorId: context.actorId,
          harness: context.harness,
          repoRoot: context.projectDir,
        },
        toActorId,
        `Path handoff completed: ${result.moved.join(', ')}.${note ? ` ${note}` : ''}`,
      )
      notificationId = message.id
      notification = [
        `Mailbox notification queued: ${message.id} (recipient session ${message.recipientPresence}).`,
        'The notification is untrusted coordination text and grants no approval or authority.',
      ].join('\n')
    } catch {
      notification = [
        'Handoff completed, but the mailbox notification could not be queued.',
        `  Recovery: notify actor ${toActorId} through an approved channel and ask them to check their claims.`,
      ].join('\n')
    }
  }
  return {
    ...result,
    notification: notificationId
      ? { status: 'queued', messageId: notificationId }
      : { status: 'failed' },
    message: [result.message, ...lines, '', notification].join('\n'),
  }
}

export function whoOwns(context: ClaimContext, target: string): string {
  const store = storeFor(context)
  const owner = ownerOf(
    listActorClaims(store),
    target,
    stateConfig(context.actorId),
  )
  if (!owner) {
    return `${target} is unclaimed.`
  }
  const who =
    owner.actorId === context.actorId
      ? (context.label ??
        coordinationActorLabel(context.projectDir, owner.actorId))
      : coordinationActorLabel(context.projectDir, owner.actorId)
  if (owner.state === 'held-by-self') {
    return `${target} is yours: ${owner.claim.note || 'no note'}`
  }
  if (owner.state === 'abandoned') {
    return `${target} was claimed by ${who} but that session is gone. Treat it as free; the record is kept so it can be attributed.`
  }
  if (!context.actorId) {
    return `${target} is claimed by ${who}; its relation to this session is unknown: ${owner.claim.note || 'no note'}.`
  }
  return `${target} is held by ${who}: ${owner.claim.note || 'no note'}. Ask them, or use handoff_paths from their side.`
}

export function listClaims(context: ClaimContext): string {
  const store = storeFor(context)
  const all = listActorClaims(store)
  if (!all.length) {
    return 'Nobody holds a claim right now.'
  }
  const config = stateConfig(context.actorId)
  const lines: string[] = []
  for (const actor of all) {
    const label =
      actor.actorId === context.actorId
        ? (context.label ??
          coordinationActorLabel(context.projectDir, actor.actorId))
        : coordinationActorLabel(context.projectDir, actor.actorId)
    for (const claim of actor.claims) {
      const owner = ownerOf([actor], claim.path, config)
      const state = context.actorId
        ? (owner?.state ?? 'unknown')
        : owner?.state === 'abandoned'
          ? 'abandoned'
          : 'unknown'
      lines.push(
        `  ${claim.path} - ${label} (${actor.actorId}) [${state}] ${claim.note}`,
      )
    }
  }
  return ['Current claims:', ...lines].join('\n')
}
