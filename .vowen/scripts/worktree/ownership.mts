import path from 'node:path'
import process from 'node:process'

import { resolveCoordinationIdentity } from '../coordination/identity.mts'
import type {
  CoordinationEnvironment,
  CoordinationHarness,
  CoordinationIdentity,
} from '../coordination/identity.mts'
import { isCoordinationHarness } from '../coordination/identity.mts'
import {
  getActiveGitDispatchCache,
  readLocalDefaultBranchFs,
  resolveGitCheckoutFs,
} from '../git/fs-checkout.mts'
import { readAgentWorktreeScopeFromGitDir } from './agent/scope.mts'

export interface AgentWorktreeCheckout {
  readonly root: string
  readonly gitDirectory: string
  readonly commonDirectory: string
  readonly shared: boolean
  readonly actorId: string | undefined
}

export interface AgentWorktreeSession {
  readonly authorization_harness?: CoordinationHarness | undefined
  readonly session_id?: string | undefined
}

export function agentWorktreeActorId(
  payload: AgentWorktreeSession,
): string | undefined {
  if (!payload.session_id?.trim()) {
    return undefined
  }
  return resolveCoordinationIdentity(
    {},
    {
      harness: payload.authorization_harness ?? 'claude',
      sessionId: payload.session_id,
    },
  )?.actorId
}

export function resolveAgentWorktreeCreatorIdentity(
  environment: CoordinationEnvironment,
): CoordinationIdentity | undefined {
  const harness = environment['VOWEN_AUTHORIZATION_HARNESS']
  const sessionId = environment['VOWEN_AUTHORIZATION_SESSION_ID']
  if (harness !== undefined || sessionId !== undefined) {
    return isCoordinationHarness(harness) && sessionId?.trim()
      ? resolveCoordinationIdentity({}, { harness, sessionId })
      : undefined
  }
  return resolveCoordinationIdentity({
    ...environment,
    CODEX_SESSION_ID:
      environment['CODEX_THREAD_ID'] ?? environment['CODEX_SESSION_ID'],
  })
}

export function readAgentWorktreeCreatorIdentity():
  | CoordinationIdentity
  | undefined {
  return resolveAgentWorktreeCreatorIdentity({
    CLAUDE_CODE_SESSION_ID: process.env['CLAUDE_CODE_SESSION_ID'],
    CODEX_SESSION_ID: process.env['CODEX_SESSION_ID'],
    CODEX_THREAD_ID: process.env['CODEX_THREAD_ID'],
    OPENCODE_SESSION_ID: process.env['OPENCODE_SESSION_ID'],
    VOWEN_AUTHORIZATION_HARNESS: process.env['VOWEN_AUTHORIZATION_HARNESS'],
    VOWEN_AUTHORIZATION_SESSION_ID:
      process.env['VOWEN_AUTHORIZATION_SESSION_ID'],
  })
}

export function readAgentWorktreeCheckout(
  repo: string,
): AgentWorktreeCheckout | undefined {
  const cache = getActiveGitDispatchCache()
  const key = cache ? path.resolve(repo) : ''
  if (cache && cache.worktreeCheckouts.has(key)) {
    return cache.worktreeCheckouts.get(key) as AgentWorktreeCheckout | undefined
  }
  const info = resolveGitCheckoutFs(repo)
  const checkout: AgentWorktreeCheckout | undefined = info
    ? {
        root: info.root,
        gitDirectory: info.gitDirectory,
        commonDirectory: info.commonDirectory,
        shared:
          info.branch !== undefined &&
          info.branch === readLocalDefaultBranchFs(info.commonDirectory),
        actorId:
          info.gitDirectory === info.commonDirectory
            ? undefined
            : readAgentWorktreeScopeFromGitDir(info.gitDirectory)?.actorId,
      }
    : undefined
  if (cache) {
    cache.worktreeCheckouts.set(key, checkout)
  }
  return checkout
}

export function agentWorktreeAdmission(
  checkout: AgentWorktreeCheckout,
  actorId: string | undefined,
  options: {
    readonly context?: AgentWorktreeCheckout | undefined
    readonly readOnlyPrimary?: boolean | undefined
  } = {},
): 'foreign-repository' | 'unowned' | 'peer-owned' | undefined {
  if (
    options.context &&
    options.context.commonDirectory !== checkout.commonDirectory
  ) {
    return 'foreign-repository'
  }
  if (
    checkout.shared ||
    (options.readOnlyPrimary &&
      checkout.gitDirectory === checkout.commonDirectory)
  ) {
    return undefined
  }
  if (!actorId || !checkout.actorId) {
    return 'unowned'
  }
  return checkout.actorId === actorId ? undefined : 'peer-owned'
}
