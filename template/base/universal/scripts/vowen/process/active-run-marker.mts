/**
 * Active-run markers — a pidfile contract between long-running keel
 * commands, coverage, full builds, and the stale-process-sweeper hook.
 *
 * The sweeper's "stuck" heuristic kills live-parent test workers that run
 * long at high CPU and RSS. A coverage-instrumented vitest worker looks
 * exactly like that while perfectly healthy (incident: three consecutive
 * `pnpm run cover` runs SIGKILLed at ~15 minutes with flat ~650MB RSS).
 * A command that registers an active-run marker declares "my worker tree
 * is doing real work"; the sweeper's stuck branch skips descendants of a
 * live registered pid. Orphan reaping is unaffected — a dead registrant's
 * marker is ignored, and cleaned by the next writer.
 *
 * CONTRACT (the sweeper hook implements its own tiny reader against the
 * same layout — keep in lockstep with
 * `.claude/hooks/vowen/stale-process-sweeper/index.mts`):
 * directory  ~/.claude/hooks/stale-process-sweeper/active-runs/
 * entry      one empty file per registrant, named `<pid>`
 * liveness   the file counts only while `kill -0 <pid>` succeeds.
 */

import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

import { strictDeleteSync } from '../fs/strict.mts'

import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { resolveActiveRunDir } from '../paths.mts'

export function activeRunsDir(homeDir?: string | undefined): string {
  return resolveActiveRunDir(homeDir ?? os.homedir())
}

function pidIsAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 1) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export interface MarkerOptions {
  readonly homeDir?: string | undefined
  readonly pid?: number | undefined
}

// Register the calling process as an active run. Prunes markers whose
// registrant died without unregistering (a crash or SIGKILL).
export function registerActiveRun(options?: MarkerOptions | undefined): void {
  const opts = { __proto__: null, ...options }
  const dir = activeRunsDir(opts.homeDir)
  mkdirSync(dir, { recursive: true })
  for (const entry of readdirSync(dir)) {
    if (!pidIsAlive(Number(entry))) {
      // `base` is the marker dir, which sits under the per-user home rather
      // than the repo - without naming it the delete falls back to the repo
      // root and refuses every prune as out-of-tree.
      strictDeleteSync(path.join(dir, entry), {
        base: dir,
        where: '_shared/active-run-marker.mts',
      })
    }
  }
  writeThroughMirrorLock(path.join(dir, String(opts.pid ?? process.pid)), '')
}

export function unregisterActiveRun(options?: MarkerOptions | undefined): void {
  const opts = { __proto__: null, ...options }
  const dir = activeRunsDir(opts.homeDir)
  const file = path.join(dir, String(opts.pid ?? process.pid))
  if (existsSync(file)) {
    // `allowedDirs` names the marker dir, which sits under the per-user home
    // rather than the repo. Without it the delete refuses as out-of-tree, and
    // that refusal threw from a caller's `finally` — replacing the real error
    // with a delete message and leaking the marker, which then broke the next
    // run's prune.
    safeDeleteSync(file, { allowedDirs: [dir] })
  }
}

/**
 * True when another live process has a registered active run. A concurrent
 * vitest invocation during a coverage run cleans the shared coverage/.tmp
 * and ENOENTs the outer run's v8 reports (two live incidents on
 * 2026-07-11), so test runners consult this before starting. The caller's
 * own pid never counts.
 */
export function hasLivePeerActiveRun(
  options?: MarkerOptions | undefined,
): boolean {
  const opts = { __proto__: null, ...options }
  const dir = activeRunsDir(opts.homeDir)
  if (!existsSync(dir)) {
    return false
  }
  const self = opts.pid ?? process.pid
  for (const entry of readdirSync(dir)) {
    const pid = Number(entry)
    if (pid !== self && pidIsAlive(pid)) {
      return true
    }
  }
  return false
}

export function readLiveActiveRunPids(
  options: { homeDir?: string | undefined } = {},
): Set<number> {
  let entries: string[]
  try {
    entries = readdirSync(activeRunsDir(options.homeDir))
  } catch {
    return new Set()
  }
  return new Set(entries.map(Number).filter(pidIsAlive))
}
