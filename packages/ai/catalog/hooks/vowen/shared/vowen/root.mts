import { sharedTemplateBaseAgentsMdPath } from '../../../../../../../.vowen/scripts/paths/util.mts'
/*
 * @file Locate vowen's source-of-truth tree from any vowen repo
 *   session. Hooks that enforce vowen-level invariants (e.g.
 *   new-hook-claude-md-guard ensuring every vowen hook has a CLAUDE.md
 *   citation) need to read `template/base/universal/CLAUDE.md` — the canonical vowen block —
 *   regardless of which session the assistant is operating from.
 *   CLAUDE_PROJECT_DIR points at the _session's_ project; that's vowen-cli
 *   most of the time, not vowen. Resolution order:
 *
 *   1. The session's project dir IS vowen.
 *   2. A sibling directory named `vowen` at `../`.
 *   3. A grandparent layout (worktrees): `../../vowen`.
 *   4. `$HOME/projects/vowen` — the documented vowen checkout layout.
 *   5. `$VOWEN_DIR` env override — escape hatch for non-standard
 *      layouts. Returns the absolute path to the vowen repo root (the dir
 *      containing `template/`), or `undefined` when none of the lookups
 *      resolves. Callers should fail-open on undefined (the hook can't enforce
 *      a rule it can't read).
 */

import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveProjectPath } from '../paths.mts'

/**
 * Walk the candidate list and return the first hit. Cheap — at most 5 file-stat
 * probes, all on local disk.
 */
export function findVowenRoot(
  options: { startDir?: string | undefined } = {},
): string | undefined {
  const startDir = options.startDir ?? resolveProjectPath()

  // 1. Override via env var — used by CI / non-standard layouts.
  const envOverride = process.env['VOWEN_DIR']
  if (envOverride && isVowenRoot(envOverride)) {
    return envOverride
  }

  const candidates: string[] = [
    // 2. The session's project dir IS the vowen.
    startDir,
    // 3. A sibling repo named vowen.
    path.join(startDir, '..', 'vowen'),
    // 4. Worktree layout — vowen is two levels up.
    path.join(startDir, '..', '..', 'vowen'),
    // 5. Documented vowen layout under $HOME.
    path.join(os.homedir(), 'projects', 'vowen'),
  ]

  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    if (isVowenRoot(candidate)) {
      return path.resolve(candidate)
    }
  }
  return undefined
}

/**
 * Convenience: return the path to `template/base/universal/CLAUDE.md` (the
 * canonical vowen block) if the vowen can be located, else undefined.
 */
export function findVowenTemplateClaudeMd(
  options: { startDir?: string | undefined } = {},
): string | undefined {
  const root = findVowenRoot(options)
  if (!root) {
    return undefined
  }
  return sharedTemplateBaseAgentsMdPath(root)
}

/**
 * Test whether `dir` is a vowen checkout. Looks for the
 * `template/base/universal/CLAUDE.md` byte-canonical marker — every vowen
 * has this file, downstream repos don't. (The canonical seed moved from
 * `template/` to `template/base/universal/`; a stale `template/CLAUDE.md` probe
 * here returned false for the real vowen, silently disabling every guard
 * that locates the source.)
 */
export function isVowenRoot(dir: string): boolean {
  if (!existsSync(dir)) {
    return false
  }
  return existsSync(sharedTemplateBaseAgentsMdPath(dir))
}
