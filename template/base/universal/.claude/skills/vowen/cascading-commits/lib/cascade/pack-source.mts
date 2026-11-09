import { isPlainObject } from '../../../../../../scripts/vowen/objects/plain-object.mts'
import type { CascadeHydrationSource } from './hydration.mts'

// OCI publication identities require the full Git revision and a SHA-256 manifest digest.
const SHA_RE = /^[0-9a-f]{40}$/u
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/u

interface StatusCommandResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

export function needsCascadePackHydration(
  syncTargets: readonly string[],
  options: { readonly dryRun?: boolean | undefined } = {},
): boolean {
  const config = { __proto__: null, ...options }
  return config.dryRun !== true && syncTargets.includes('all')
}

export function assertCurrentCascadeSource(
  revision: string,
  current: StatusCommandResult,
): void {
  if (!SHA_RE.test(revision)) {
    throw new Error(
      'Cascade source is invalid. Where: template SHA. Saw a non-full revision; wanted a 40-character commit SHA. Fix: pass the full Keel HEAD SHA.',
    )
  }
  if (current.status !== 0 || current.stdout.trim() !== revision) {
    throw new Error(
      `Cascade source differs. Where: live Keel checkout. Saw ${current.stdout.trim() || 'no HEAD'}; wanted ${revision}. Fix: use the current committed Keel HEAD.`,
    )
  }
}

export function assertLiveCascadeSource(
  revision: string,
  current: StatusCommandResult,
  template: StatusCommandResult,
): void {
  assertCurrentCascadeSource(revision, current)
  if (template.status !== 0 || template.stdout.trim()) {
    throw new Error(
      'Cascade source changed. Where: live Keel template. Saw an unreadable or dirty template; wanted the committed source tree. Fix: finish the active source edit before continuing the wave.',
    )
  }
}

export function verifiedCascadePackSource(
  revision: string,
  command: StatusCommandResult,
): CascadeHydrationSource {
  if (command.status !== 0) {
    throw new Error(
      `Keel-pack status failed. Where: publication probe. Saw exit ${command.status}: ${command.stderr.trim()}; wanted verified status. Fix: publish the green pack before cascading.`,
    )
  }
  const jsonLine = command.stdout
    .split(/\r?\n/u)
    .findLast(line => line.trim().startsWith('{'))
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonLine ?? '') as unknown
  } catch {
    throw new Error(
      'Keel-pack status failed. Where: publication probe. Saw invalid JSON; wanted a verified status result. Fix: rerun keel-pack:status --json.',
    )
  }
  if (
    !isPlainObject(parsed) ||
    parsed['ok'] !== true ||
    parsed['exitCode'] !== 0 ||
    !isPlainObject(parsed['data'])
  ) {
    throw new Error(
      'Keel-pack status failed. Where: publication probe. Saw an unsuccessful result; wanted ok=true, exitCode=0, and status data. Fix: repair keel-pack:status before cascading.',
    )
  }
  const record = parsed['data']
  if (
    !SHA_RE.test(revision) ||
    record['revision'] !== revision ||
    record['publication'] !== 'verified' ||
    record['consumerAvailable'] !== true ||
    typeof record['digest'] !== 'string' ||
    !DIGEST_RE.test(record['digest'])
  ) {
    throw new Error(
      'Keel-pack status failed. Where: publication probe. Saw a missing or different pack; wanted this exact verified revision and digest. Fix: complete keel-pack publication before cascading.',
    )
  }
  return { revision, digest: record['digest'] }
}
