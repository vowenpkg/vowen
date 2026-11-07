import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import path from 'node:path'

import { missingScopes, parseGhAuthStatus } from '../../registry/gh-auth.mts'
import type { GhAuthState } from '../../registry/gh-auth.mts'
import { GH_LOGIN_SCOPES } from '../../registry/gh-device-flow.mts'

export type GhTokenSourceKind =
  | 'keyring'
  | 'environment'
  | 'hosts-file'
  | 'unknown'

export interface GhStorageDiagnostic {
  readonly stage: 'read' | 'import' | 'verify'
  readonly source: GhTokenSourceKind
  readonly reason:
    | 'available'
    | 'missing'
    | 'read-failed'
    | 'account-or-scope-mismatch'
    | 'import-failed'
    | 'verified'
    | 'verification-failed'
    | 'status-read-failed'
  readonly nativeStatus?: number | null | undefined
  readonly spawnErrorCode?: string | undefined
}

export function ghTokenSourceKind(
  state: GhAuthState | undefined,
): GhTokenSourceKind {
  const source = state?.tokenSource ?? ''
  const normalizedSource = source.replaceAll(String.fromCharCode(92), '/')
  const normalizedLowerSource = normalizedSource.toLowerCase()
  if (normalizedLowerSource === 'keyring') {
    return 'keyring'
  }
  if (
    normalizedLowerSource === 'gh_enterprise_token' ||
    normalizedLowerSource === 'gh_token' ||
    normalizedLowerSource === 'github_enterprise_token' ||
    normalizedLowerSource === 'github_token'
  ) {
    return 'environment'
  }
  if (
    path.isAbsolute(normalizedSource) ||
    path.win32.isAbsolute(source) ||
    normalizedSource.startsWith('~')
  ) {
    return 'hosts-file'
  }
  return 'unknown'
}

function nativeGhEnvironment(): NodeJS.ProcessEnv {
  const env = { ...safeProcessEnv() }
  delete env['GH_ENTERPRISE_TOKEN']
  delete env['GH_TOKEN']
  delete env['GITHUB_ENTERPRISE_TOKEN']
  delete env['GITHUB_TOKEN']
  return env
}

function safeSpawnErrorCode(error: Error | undefined): string | undefined {
  const code =
    error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  return code && /^[A-Z][A-Z0-9_]{0,31}$/.test(code) ? code : undefined
}

interface GhAuthStatusRead {
  readonly state: GhAuthState | undefined
  readonly nativeStatus: number | null
  readonly spawnErrorCode: string | undefined
}

function readGhAuthStatus(env: NodeJS.ProcessEnv): GhAuthStatusRead {
  const result = spawnSync(
    'gh',
    ['auth', 'status', '--hostname', 'github.com'],
    {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  return {
    state:
      result.error !== undefined || result.status !== 0
        ? undefined
        : parseGhAuthStatus(
            `${String(result.stdout ?? '')}\n${String(result.stderr ?? '')}`,
          ),
    nativeStatus: result.status,
    spawnErrorCode: safeSpawnErrorCode(result.error),
  }
}

function failedStatusDiagnostic(
  stage: 'read' | 'verify',
  result: GhAuthStatusRead,
): GhStorageDiagnostic {
  const stateAvailable = result.state !== undefined
  return {
    stage,
    source: ghTokenSourceKind(result.state),
    reason: stateAvailable
      ? stage === 'read'
        ? 'account-or-scope-mismatch'
        : 'verification-failed'
      : 'status-read-failed',
    nativeStatus: result.nativeStatus,
    ...(result.spawnErrorCode ? { spawnErrorCode: result.spawnErrorCode } : {}),
  }
}

function candidateMatches(
  state: GhAuthState | undefined,
  expectedLogin: string | undefined,
): state is GhAuthState {
  return !!(
    state?.authenticated &&
    !missingScopes(state, GH_LOGIN_SCOPES).length &&
    (!expectedLogin ||
      state.account?.toLowerCase() === expectedLogin.toLowerCase())
  )
}

export async function verifyGhCliCredential(
  expectedLogin: string | undefined,
  options: {
    onDiagnostic?: ((diagnostic: GhStorageDiagnostic) => void) | undefined
  } = {},
): Promise<boolean> {
  const report = options.onDiagnostic ?? (() => undefined)
  const nativeRead = readGhAuthStatus(nativeGhEnvironment())
  const nativeState = nativeRead.state
  if (!candidateMatches(nativeState, expectedLogin)) {
    report(failedStatusDiagnostic('read', nativeRead))
    return false
  }
  const verification = spawnSync(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      '--silent',
      'user/memberships/orgs?per_page=1',
    ],
    {
      env: nativeGhEnvironment(),
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 15_000,
    },
  )
  if (verification.error !== undefined || verification.status !== 0) {
    report({
      stage: 'verify',
      source: ghTokenSourceKind(nativeState),
      reason: 'verification-failed',
      nativeStatus: verification.status,
      ...(safeSpawnErrorCode(verification.error)
        ? { spawnErrorCode: safeSpawnErrorCode(verification.error) }
        : {}),
    })
    return false
  }
  report({
    stage: 'verify',
    source: ghTokenSourceKind(nativeState),
    reason: 'verified',
  })
  return true
}
