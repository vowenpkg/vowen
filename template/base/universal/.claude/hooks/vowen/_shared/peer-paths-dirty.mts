/*
 * @file Dirty-worktree path classification shared by peer-path guards.
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { statSync } from 'node:fs'
import path from 'node:path'

import { isUntrackedByDefault } from './peer-paths-shell.mts'
import type { PeerPathsOptions } from './peer-paths-shell.mts'
import { spawnTimeoutMs } from './spawn-timeout.mts'

// A peer path must have changed within this window to count. Stale dirt left
// over from before the session opened is not a live parallel agent.
const DEFAULT_MAX_AGE_MS = 30 * 60 * 1000

export interface DirtyEntry {
  readonly status: string
  readonly path: string
}

export type PeerDirtyPathInspection =
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false }

/**
 * Parse `git status --porcelain` output, dropping untracked-by-default trees.
 * Rename entries (`R old -> new`) resolve to the new path.
 */
export function parsePorcelain(out: string): DirtyEntry[] {
  const entries: DirtyEntry[] = []
  const lines = out.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!line) {
      continue
    }
    const status = line.slice(0, 2)
    const rest = line.slice(3)
    const arrow = rest.indexOf(' -> ')
    const filePath = arrow === -1 ? rest : rest.slice(arrow + 4)
    if (isUntrackedByDefault(filePath)) {
      continue
    }
    entries.push({ status, path: filePath })
  }
  return entries
}

/**
 * Dirty paths this session did NOT author and that changed recently — the
 * fingerprint of a concurrent agent on the same `.git/`. A path qualifies when:
 *
 * - It's dirty (modified / deleted / untracked, minus vendored trees), AND - its
 *   resolved absolute path is not in `touched`, AND - its on-disk mtime is
 *   within `maxAgeMs` of `now`, AND - it is not a staged rename (index column
 *   `R`), which is always a deliberate `git mv` in this checkout, never a
 *   parallel agent's loose edit. Deleted paths, no mtime, are included only if
 *   their status is `D` — a delete by another agent is still peer. Returns
 *   repo-relative paths.
 */
export function listPeerDirtyPaths(
  repoDir: string,
  touched: ReadonlySet<string>,
  options?: PeerPathsOptions | undefined,
): string[] {
  const inspection = inspectPeerDirtyPaths(repoDir, touched, options)
  return inspection.ok ? [...inspection.paths] : []
}

export function inspectPeerDirtyPaths(
  repoDir: string,
  touched: ReadonlySet<string>,
  options?: PeerPathsOptions | undefined,
): PeerDirtyPathInspection {
  const opts = { __proto__: null, ...options } as typeof options
  const maxAgeMs = opts?.maxAgeMs ?? DEFAULT_MAX_AGE_MS
  const now = opts?.now ?? Date.now()
  // stdioString:false → raw Buffer stdout. The lib-stable default trims the
  // WHOLE output, eating the first line's leading status column (` M path`
  // reads as staged with the path beheaded by one byte) — the same hazard
  // scripts/vowen/git/porcelain.mts guards against.
  const r = spawnSync('git', ['status', '--porcelain'], {
    cwd: repoDir,
    stdioString: false,
    timeout: spawnTimeoutMs(5000),
  })
  if (r.status !== 0) {
    return { ok: false }
  }
  const peer: string[] = []
  for (const entry of parsePorcelain(String(r.stdout))) {
    const abs = path.resolve(repoDir, entry.path)
    if (touched.has(abs)) {
      continue
    }
    // A staged rename (index column `R`, e.g. `R ` / `RM`) is a deliberate
    // `git mv` / `git add` that landed in THIS checkout's index — a parallel
    // agent's loose edit never shows up pre-staged in our index, it shows as an
    // unstaged ` M` / `??`. Without this, a `git mv old new` whose destination
    // path got variable-expanded in the Bash command (so `addTouchedFromBash`
    // couldn't capture the literal target) reads as peer, and the guard
    // false-blocks the session's own renamed file. The index-column check keys
    // off the rename being staged, not off authorship parsing.
    if (entry.status[0] === 'R') {
      continue
    }
    const isDelete = entry.status.includes('D')
    let recent = isDelete
    if (!recent) {
      try {
        recent = now - statSync(abs).mtimeMs <= maxAgeMs
      } catch {
        return { ok: false }
      }
    }
    if (recent) {
      peer.push(entry.path)
    }
  }
  return { ok: true, paths: peer }
}
