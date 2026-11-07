import crypto from 'node:crypto'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export type CoordinationHarness = 'claude' | 'codex' | 'opencode'

export function isCoordinationHarness(
  value: unknown,
): value is CoordinationHarness {
  return value === 'claude' || value === 'codex' || value === 'opencode'
}

export interface CoordinationIdentity {
  readonly actorId: string
  readonly harness: CoordinationHarness
  readonly label: string
}

export interface ExplicitSessionContext {
  readonly harness?: CoordinationHarness | undefined
  readonly sessionId?: string | undefined
}

export type ExplicitCoordinationSessionParse =
  | { readonly identity: ExplicitSessionContext }
  | { readonly error: string }

function parseExplicitValue(
  argv: readonly string[],
  index: number,
): { readonly value?: string | undefined; readonly next: number } | undefined {
  const value = argv[index + 1]
  if (!value || value.startsWith('-')) {
    return undefined
  }
  return { value, next: index + 1 }
}

export function parseExplicitCoordinationSession(
  argv: readonly string[],
): ExplicitCoordinationSessionParse {
  const parsed = parseIdentityFlags(argv)
  if (parsed && 'error' in parsed) {
    return { error: parsed.error }
  }
  if (!parsed) {
    return { identity: {} }
  }
  const { harness, sessionId } = parsed
  if (!isCoordinationHarness(harness) || !sessionId?.trim()) {
    return {
      error:
        'Invalid explicit session identity. Fix: pass --harness <claude|codex|opencode> --session <id>.',
    }
  }
  return { identity: { harness, sessionId } }
}

function parseIdentityFlags(
  argv: readonly string[],
):
  | { readonly harness: string; readonly sessionId: string }
  | { readonly error: string }
  | undefined {
  let harness: string | undefined
  let sessionId: string | undefined
  let sawIdentityFlag = false
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const argument = argv[i]!
    if (argument === '--harness') {
      const parsed = parseExplicitValue(argv, i)
      if (harness !== undefined || !parsed) {
        return { error: 'Invalid --harness value.' }
      }
      sawIdentityFlag = true
      harness = parsed.value
      i = parsed.next
    } else if (argument === '--session') {
      const parsed = parseExplicitValue(argv, i)
      if (sessionId !== undefined || !parsed) {
        return { error: 'Invalid --session value.' }
      }
      sawIdentityFlag = true
      sessionId = parsed.value
    } else if (
      argument === '--note' ||
      argument === '--text' ||
      argument === '--to'
    ) {
      i += 1
    }
  }
  if (!sawIdentityFlag) {
    return undefined
  }
  if (!harness || !sessionId) {
    return {
      error:
        'Invalid explicit session identity. Fix: pass --harness <claude|codex|opencode> --session <id>.',
    }
  }
  return { harness, sessionId }
}

export type CoordinationEnvironment = Readonly<
  Record<string, string | undefined>
>

const HARNESS_SESSIONS: ReadonlyArray<{
  readonly harness: CoordinationHarness
  readonly variables: readonly string[]
}> = [
  { harness: 'claude', variables: ['CLAUDE_CODE_SESSION_ID'] },
  {
    harness: 'codex',
    variables: ['CODEX_SESSION_ID', 'CODEX_THREAD_ID'],
  },
  { harness: 'opencode', variables: ['OPENCODE_SESSION_ID'] },
]

function sessionValue(
  environment: CoordinationEnvironment,
  variables: readonly string[],
): string | undefined {
  for (let i = 0, { length } = variables; i < length; i += 1) {
    const value = environment[variables[i]!]?.trim()
    if (value) {
      return value
    }
  }
  return undefined
}

export function resolveCoordinationIdentity(
  environment: CoordinationEnvironment,
  explicit: ExplicitSessionContext = {},
): CoordinationIdentity | undefined {
  if (!explicit || typeof explicit !== 'object') {
    return undefined
  }
  const explicitHarness = explicit.harness
  const rawSessionId = explicit.sessionId
  if (!isExplicitIdentityValid(explicitHarness, rawSessionId)) {
    return undefined
  }
  const explicitSessionId = rawSessionId?.trim()
  let harness = explicitHarness
  let sessionId = explicitSessionId
  const candidates: Array<{
    harness: CoordinationHarness
    sessionId: string
  }> = []

  for (let i = 0, { length } = HARNESS_SESSIONS; i < length; i += 1) {
    const source = HARNESS_SESSIONS[i]!
    const detected = sessionValue(environment, source.variables)
    if (detected) {
      candidates.push({ harness: source.harness, sessionId: detected })
    }
  }

  const resolved = resolveSessionCandidate(
    candidates,
    harness,
    explicitSessionId,
  )
  if (!resolved) {
    return undefined
  }
  harness = resolved.harness
  sessionId = resolved.sessionId

  const actorId = crypto
    .createHash('sha256')
    .update(`${harness}\0${sessionId}`)
    .digest('hex')
    .slice(0, 16)

  return { actorId, harness, label: `${harness} session` }
}

function isExplicitIdentityValid(
  harness: unknown,
  sessionId: unknown,
): boolean {
  return (
    (harness === undefined || isCoordinationHarness(harness)) &&
    (sessionId === undefined || typeof sessionId === 'string')
  )
}

function resolveSessionCandidate(
  candidates: ReadonlyArray<{
    harness: CoordinationHarness
    sessionId: string
  }>,
  harness: CoordinationHarness | undefined,
  explicitSessionId: string | undefined,
): { harness: CoordinationHarness; sessionId: string } | undefined {
  if (harness) {
    const sessionId =
      explicitSessionId ??
      candidates.find(candidate => candidate.harness === harness)?.sessionId
    return sessionId ? { harness, sessionId } : undefined
  }
  if (explicitSessionId || candidates.length !== 1) {
    return undefined
  }
  return candidates[0]
}

export function readCoordinationIdentity(
  explicit: ExplicitSessionContext = {},
): CoordinationIdentity | undefined {
  return resolveCoordinationIdentity(
    {
      CLAUDE_CODE_SESSION_ID: getEnvValue('CLAUDE_CODE_SESSION_ID'),
      CODEX_SESSION_ID: getEnvValue('CODEX_SESSION_ID'),
      CODEX_THREAD_ID: getEnvValue('CODEX_THREAD_ID'),
      OPENCODE_SESSION_ID: getEnvValue('OPENCODE_SESSION_ID'),
    },
    explicit,
  )
}
