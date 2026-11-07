import { sharedTemplateBaseAgentsMdPath } from '../../../../scripts/vowen/paths/util.mts'
/*
 * @file Locate keel's source-of-truth tree from any keel repo
 *   session. Hooks that enforce keel-level invariants (e.g.
 *   new-hook-claude-md-guard ensuring every keel hook has a CLAUDE.md
 *   citation) need to read `template/base/universal/CLAUDE.md` — the canonical keel block —
 *   regardless of which session the assistant is operating from.
 *   CLAUDE_PROJECT_DIR points at the _session's_ project; that's keel-cli
 *   most of the time, not keel. Resolution order:
 *
 *   1. The session's project dir IS keel.
 *   2. A sibling directory named `keel` at `../`.
 *   3. A grandparent layout (worktrees): `../../vowen`.
 *   4. `$HOME/projects/vowen` — the documented keel checkout layout.
 *   5. `$KEEL_DIR` env override — escape hatch for non-standard
 *      layouts. Returns the absolute path to the keel repo root (the dir
 *      containing `template/`), or `undefined` when none of the lookups
 *      resolves. Callers should fail-open on undefined (the hook can't enforce
 *      a rule it can't read).
 */

import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveProjectPath } from './paths.mts'

/**
 * Walk the candidate list and return the first hit. Cheap — at most 5 file-stat
 * probes, all on local disk.
 */
export function findKeelRoot(
  options: { startDir?: string | undefined } = {},
): string | undefined {
  const startDir = options.startDir ?? resolveProjectPath()

  // 1. Override via env var — used by CI / non-standard layouts.
  const envOverride = process.env['KEEL_DIR']
  if (envOverride && isKeelRoot(envOverride)) {
    return envOverride
  }

  const candidates: string[] = [
    // 2. The session's project dir IS the keel.
    startDir,
    // 3. A sibling repo named keel.
    path.join(startDir, '..', 'keel'),
    // 4. Worktree layout — keel is two levels up.
    path.join(startDir, '..', '..', 'keel'),
    // 5. Documented keel layout under $HOME.
    path.join(os.homedir(), 'projects', 'keel'),
  ]

  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    if (isKeelRoot(candidate)) {
      return path.resolve(candidate)
    }
  }
  return undefined
}

/**
 * Convenience: return the path to `template/base/universal/CLAUDE.md` (the
 * canonical keel block) if the keel can be located, else undefined.
 */
export function findKeelTemplateClaudeMd(
  options: { startDir?: string | undefined } = {},
): string | undefined {
  const root = findKeelRoot(options)
  if (!root) {
    return undefined
  }
  return sharedTemplateBaseAgentsMdPath(root)
}

/**
 * Test whether `dir` is a keel checkout. Looks for the
 * `template/base/universal/CLAUDE.md` byte-canonical marker — every keel
 * has this file, downstream repos don't. (The canonical seed moved from
 * `template/` to `template/base/universal/`; a stale `template/CLAUDE.md` probe
 * here returned false for the real keel, silently disabling every guard
 * that locates the source.)
 */
export function isKeelRoot(dir: string): boolean {
  if (!existsSync(dir)) {
    return false
  }
  return existsSync(sharedTemplateBaseAgentsMdPath(dir))
}
