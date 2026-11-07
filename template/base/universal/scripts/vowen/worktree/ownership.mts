import { realpathSync } from 'node:fs'
import path from 'node:path'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'

import { resolveCoordinationIdentity } from '../coordination/identity.mts'
import type {
  CoordinationEnvironment,
  CoordinationHarness,
  CoordinationIdentity,
} from '../coordination/identity.mts'
import { isCoordinationHarness } from '../coordination/identity.mts'
import { gitSync } from '../git/exec.mts'
import { readAgentWorktreeScope } from './agent/scope.mts'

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

function worktreeGitOutput(
  repo: string,
  args: readonly string[],
): string | undefined {
  const result = gitSync(args, { cwd: repo })
  const output = String(result.stdout ?? '').trim()
  return result.status === 0 && output ? output : undefined
}

function worktreeDefaultBranch(repo: string): string | undefined {
  const symbolic = worktreeGitOutput(repo, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'refs/remotes/origin/HEAD',
  ])
  if (symbolic?.startsWith('origin/')) {
    return symbolic.slice('origin/'.length)
  }
  for (const branch of ['main', 'master']) {
    if (
      gitSync(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], {
        cwd: repo,
      }).status === 0
    ) {
      return branch
    }
  }
  return undefined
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
  const harness = environment['KEEL_AUTHORIZATION_HARNESS']
  const sessionId = environment['KEEL_AUTHORIZATION_SESSION_ID']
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
    CLAUDE_CODE_SESSION_ID: getEnvValue('CLAUDE_CODE_SESSION_ID'),
    CODEX_SESSION_ID: getEnvValue('CODEX_SESSION_ID'),
    CODEX_THREAD_ID: getEnvValue('CODEX_THREAD_ID'),
    OPENCODE_SESSION_ID: getEnvValue('OPENCODE_SESSION_ID'),
    KEEL_AUTHORIZATION_HARNESS: getEnvValue('KEEL_AUTHORIZATION_HARNESS'),
    KEEL_AUTHORIZATION_SESSION_ID: getEnvValue(
      'KEEL_AUTHORIZATION_SESSION_ID',
    ),
  })
}

export function readAgentWorktreeCheckout(
  repo: string,
): AgentWorktreeCheckout | undefined {
  try {
    const root = worktreeGitOutput(repo, ['rev-parse', '--show-toplevel'])
    const gitDirectory = worktreeGitOutput(repo, [
      'rev-parse',
      '--path-format=absolute',
      '--git-dir',
    ])
    const commonDirectory = worktreeGitOutput(repo, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ])
    if (!root || !gitDirectory || !commonDirectory) {
      return undefined
    }
    const branch = worktreeGitOutput(repo, [
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ])
    return {
      root: realpathSync(root),
      gitDirectory: realpathSync(path.resolve(repo, gitDirectory)),
      commonDirectory: realpathSync(path.resolve(repo, commonDirectory)),
      shared: branch !== undefined && branch === worktreeDefaultBranch(repo),
      actorId: readAgentWorktreeScope(repo)?.actorId,
    }
  } catch {
    return undefined
  }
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
