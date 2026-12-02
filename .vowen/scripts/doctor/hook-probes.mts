import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  readAuthorizationRecords,
  resolveCodexAuthorizationRolloutPath,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/authorization/source.mts'
import { DISPATCHER_REL, HOOK_DISPATCH_TIMEOUT_MS } from '../cross-cli/run.mts'

export type DoctorHookOutcome =
  | 'bundle-missing'
  | 'identity-missing'
  | 'empty-or-unverified'
  | 'records-read'

export interface DoctorHookReport {
  readonly bundlePresent: boolean
  readonly configuredAdapterTimeoutMs: number
  readonly event: 'PreToolUse'
  readonly identityPresent: boolean
  readonly outcome: DoctorHookOutcome
  readonly parserElapsedMs: number
  readonly recordCount: number
  readonly rolloutBytes: number | undefined
}

export interface DoctorHookProbeConfig {
  readonly environment?:
    | Readonly<Record<string, string | undefined>>
    | undefined
  readonly now?: (() => number) | undefined
  readonly readRecords?: typeof readAuthorizationRecords | undefined
  readonly repoRoot: string
}

function authorizationRolloutPath(
  environment: Readonly<Record<string, string | undefined>>,
  sessionId: string | undefined,
): string | undefined {
  const configuredPath =
    environment['VOWEN_AUTHORIZATION_PATH'] ?? environment['CODEX_ROLLOUT_PATH']
  if (configuredPath) {
    return configuredPath
  }
  return sessionId
    ? resolveCodexAuthorizationRolloutPath({ environment, sessionId })
    : undefined
}

function authorizationRolloutBytes(
  rolloutPath: string | undefined,
): number | undefined {
  if (!rolloutPath) {
    return undefined
  }
  try {
    const stats = statSync(rolloutPath)
    return stats.isFile() ? stats.size : undefined
  } catch {
    return undefined
  }
}

export function runDoctorHookProbes(
  config: DoctorHookProbeConfig,
): DoctorHookReport {
  const { repoRoot } = config
  const environment = config.environment ?? process.env
  const now = config.now ?? Date.now
  const readRecords = config.readRecords ?? readAuthorizationRecords
  const bundlePresent = existsSync(path.join(repoRoot, DISPATCHER_REL))
  const sessionId =
    environment['VOWEN_AUTHORIZATION_SESSION_ID'] ??
    environment['CODEX_THREAD_ID']
  const identityPresent = Boolean(sessionId)
  const rolloutPath = authorizationRolloutPath(environment, sessionId)
  const rolloutBytes = authorizationRolloutBytes(rolloutPath)
  const startedAt = now()
  const records = readAuthorizationFixture({
    environment,
    readRecords,
    rolloutPath,
    sessionId,
  })
  const parserElapsedMs = Math.max(0, now() - startedAt)
  return {
    bundlePresent,
    configuredAdapterTimeoutMs: HOOK_DISPATCH_TIMEOUT_MS,
    event: 'PreToolUse',
    identityPresent,
    outcome: !bundlePresent
      ? 'bundle-missing'
      : !identityPresent
        ? 'identity-missing'
        : records.length > 0
          ? 'records-read'
          : 'empty-or-unverified',
    parserElapsedMs,
    recordCount: records.length,
    rolloutBytes,
  }
}

function readAuthorizationFixture(config: {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly readRecords: typeof readAuthorizationRecords
  readonly rolloutPath: string | undefined
  readonly sessionId: string | undefined
}): ReturnType<typeof readAuthorizationRecords> {
  const { environment, readRecords, rolloutPath, sessionId } = config
  if (!sessionId || !rolloutPath) {
    return []
  }
  return readRecords({ environment, harness: 'codex', rolloutPath, sessionId })
}
