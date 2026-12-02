/**
 * Shared run/timestamp/header helpers for history-rewriting skill runners
 * refreshing-history, and any sibling that wraps git in a worktree. These
 * were declared inline in refreshing-history/run.mts; squashing-history wanted
 * the same trio, so they live in one owner rather than a second copy.
 *
 * `run` is a thin spawn wrapper returning trimmed stdout/stderr, with an
 * allowFailure escape hatch that surfaces a SpawnError's partial output instead
 * of throwing. `header` prints an aligned label line. `timestamp` is a
 * filesystem-safe `YYYYMMDD-HHMMSS` stamp for worktree/branch names.
 */

import process from 'node:process'
import { format } from 'node:util'

import { spawn } from '../../../../../../../.vowen/scripts/process/child-process.mts'

const logger = {
  info: (...args: unknown[]) => console.error(`ℹ ${format(...args)}`),
}

export function header(label: string, value: string): void {
  logger.info(`  ${label}: ${value}`)
}

export interface SpawnOutcome {
  // Child exit code: 0 on success, the child's real code (fallback 1) on an
  // allowFailure'd failure. Callers gate on `.code === 0` — before this field
  // existed that comparison was silently `undefined === 0`, which misread
  // every probe (e.g. `merge-base --is-ancestor`) as a failure.
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export async function run(
  cmd: string,
  args: readonly string[],
  cwd: string,
  options: {
    readonly allowFailure?: boolean | undefined
    readonly env?: Readonly<Record<string, string>> | undefined
  } = {},
): Promise<SpawnOutcome> {
  const opts = { __proto__: null, ...options } as {
    allowFailure?: boolean | undefined
    env?: Readonly<Record<string, string>> | undefined
  }
  // Merge any extra env (e.g. the SQUASH_HISTORY=1 hook-bypass sentinel) onto
  // the inherited environment; an undefined env leaves the child's inherited.
  const childEnv = opts.env ? { ...process.env, ...opts.env } : undefined
  try {
    const result = await spawn(cmd, args, {
      cwd,
      stdioString: true,
      ...(childEnv ? { env: childEnv } : {}),
    })
    return {
      code: result.code ?? 0,
      stderr: String(result.stderr ?? ''),
      stdout: String(result.stdout ?? '').trim(),
    }
  } catch (e) {
    if (opts.allowFailure) {
      return spawnFailureOutcome(e)
    }
    if (isSpawnError(e)) {
      throw spawnFailureError(cmd, args, e)
    }
    throw e
  }
}

function isSpawnError(
  error: unknown,
): error is { code?: number | null; stdout?: unknown; stderr?: unknown } {
  return (
    error instanceof Error &&
    'code' in error &&
    (typeof error.code === 'number' || error.code === null) &&
    'stdout' in error &&
    'stderr' in error
  )
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || 'Unknown error'
  }
  if (error === null || error === undefined) {
    return 'Unknown error'
  }
  const message = String(error)
  return message === '' || message === '[object Object]'
    ? 'Unknown error'
    : message
}

/**
 * The allowFailure outcome for a thrown spawn error. Spawn failures still carry
 * stdout/stderr on the SpawnError shape, so surface them and let the caller
 * inspect the partial output; anything else reports its message with no output.
 */
export function spawnFailureOutcome(e: unknown): SpawnOutcome {
  if (isSpawnError(e)) {
    return {
      code: e.code ?? 1,
      stderr: String(e.stderr ?? ''),
      stdout: String(e.stdout ?? ''),
    }
  }
  return { code: 1, stderr: errorMessage(e), stdout: '' }
}

/**
 * The thrown error for a failed spawn: the command line, its exit code, and the
 * child's stderr when it wrote any.
 */
export function spawnFailureError(
  cmd: string,
  args: readonly string[],
  e: { code?: number | undefined; stderr?: unknown | undefined },
): Error {
  const stderrText = String(e.stderr ?? '').trim()
  return new Error(
    `${cmd} ${args.join(' ')} failed (exit ${String(e.code ?? '?')})${stderrText ? `: ${stderrText}` : ''}`,
  )
}

export function timestamp(): string {
  const now = new Date()
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  )
}
