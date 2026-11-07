import { sharedTemplateBasePath } from './paths/util.mts'
// Session and prepare triggers start the same dep-0 ensure-current primitive.
// Its ignored receipt owns the four-hour TTL, payload integrity check, and
// concurrency lock, so callers add no parallel freshness state.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { SEED_REL } from './pack/fetcher.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export function readCadenceStamp(stampPath: string): number | undefined {
  try {
    const parsed = Number(readFileSync(stampPath, 'utf8').trim())
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
  } catch {
    return undefined
  }
}

export function shouldRunCadence(
  lastCheckedMs: number | undefined,
  nowMs: number,
  ttlMs: number,
): boolean {
  return (
    lastCheckedMs === undefined ||
    lastCheckedMs > nowMs ||
    nowMs - lastCheckedMs >= ttlMs
  )
}

export function writeCadenceStamp(stampPath: string, nowMs: number): void {
  try {
    mkdirSync(path.dirname(stampPath), { recursive: true })
    writeFileSync(stampPath, String(nowMs))
  } catch {}
}

/**
 * Whether this checkout consumes a keel pack. A producer checkout holds the
 * canonical template and materializes locally.
 */
export function isPackConsumerCheckout(repoRoot: string): boolean {
  if (existsSync(sharedTemplateBasePath(repoRoot))) {
    return false
  }
  return existsSync(path.join(repoRoot, SEED_REL))
}

/**
 * Argv for the background hydration. The bootstrap owns its ignored four-hour
 * receipt, lock, integrity checks, and offline behavior.
 */
export const PACK_ENSURE_ARGS: readonly string[] = ['--quiet']

/**
 * Absolute path to the dep-0 bootstrap for `repoRoot`, or undefined when the
 * checkout does not carry it.
 */
export function packEnsureScriptPath(repoRoot: string): string | undefined {
  const abs = path.join(repoRoot, SEED_REL)
  return existsSync(abs) ? abs : undefined
}

/**
 * The repo root a hook or script should probe: the agent runner's project dir
 * when set, else the caller's fallback.
 */
export function resolveProbeRepoRoot(fallbackRepoRoot: string): string {
  // EMPTY falls back too, which `??` alone does not do. The runner injects
  // `CLAUDE_PROJECT_DIR` per-child for hooks, MCP servers and the statusline
  // only, so a caller outside those expands it to the empty string — and an
  // empty root would send the probe at the filesystem root.
  const fromRunner = getEnvValue('CLAUDE_PROJECT_DIR')
  return fromRunner ? fromRunner : fallbackRepoRoot
}

/**
 * Start ensure-current for `repoRoot`. The detached child checks the shared
 * receipt and usually exits after local filesystem reads.
 *
 * Returns whether a probe was started, so a caller can report it.
 */
/* c8 ignore start - spawns a detached child against real machine state */
export function probePackFreshness(repoRoot: string): boolean {
  if (!isPackConsumerCheckout(repoRoot)) {
    return false
  }
  const script = packEnsureScriptPath(repoRoot)
  if (script === undefined) {
    return false
  }
  try {
    const child = spawn(process.execPath, [script, ...PACK_ENSURE_ARGS], {
      cwd: repoRoot,
      detached: true,
      stdio: 'ignore',
    })
    child.catch(() => undefined)
    child.process.unref()
  } catch {
    // Fail open, see the file header.
    return false
  }
  return true
}
/* c8 ignore stop */
