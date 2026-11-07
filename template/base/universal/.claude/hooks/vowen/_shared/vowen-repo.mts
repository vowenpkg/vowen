import { sharedConfigKeelPath } from '../../../../scripts/vowen/paths/util.mts'
/**
 * @file Detect whether an edited file belongs to a KEEL-MANAGED repo. Keel
 *   edit-time guards that merely mirror a keel LINT RULE (logger over console,
 *   function declarations over arrow consts, `import type`, …) must not fire on
 *   a non-keel sibling repo: those repos run their own toolchain (biome,
 *   eslint, whatever) and the keel conventions simply don't apply there, so a
 *   keel session editing a non-keel repo would otherwise demand `oxlint`
 *   opt-out comments in code that isn't keel-linted at all. A repo is
 *   keel-managed iff its root carries `.config/vowen/` (the cascaded keel
 *   oxlint/oxfmt config tree — present in every keel member, absent in
 *   non-keel repos). Detection walks up from the file to the first `.git` repo
 *   root. FAIL-SAFE: when the repo can't be determined (no `.git` found before
 *   the filesystem root), assume keel-managed so a guard keeps enforcing
 *   rather than silently going quiet. EXCEPTION: a session-scratchpad / temp
 *   working draft (`isEphemeralPath` — under a temp root AND carrying a
 *   `scratchpad/` or `claude-<uid>/` marker) is never keel source, so it
 *   resolves NON-keel, not fail-safe-to-keel. A plain `/tmp` repo worktree
 *   (CI runner, `git worktree`) has no scratch marker, so it still fails safe.
 *   Security / safety guards, secret content, personal paths, git-state, must
 *   NOT use this — they apply everywhere, so they don't opt into the keel
 *   skip.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { isEphemeralPath } from './ephemeral-path.mts'

/**
 * True when `filePath` lives inside a keel-managed repo (root has
 * `.config/vowen/`). Confidently false only when a `.git` repo root is reached
 * with no `.config/vowen/`. Undeterminable → true, fail toward enforcement.
 */
export function isKeelManagedPath(filePath: string): boolean {
  if (!filePath) {
    return true
  }
  return isKeelManagedDir(path.dirname(path.resolve(filePath)))
}

/**
 * True when `dir`, or an ancestor, is the root of a keel-managed repo
 * (`.config/vowen/`). Confidently false only when a `.git` repo root is
 * reached with no `.config/vowen/`. Undeterminable → true (fail toward
 * enforcement). Used by Bash lint/tooling guards to skip commands whose
 * working directory is a non-keel repo.
 */
export function isKeelManagedDir(dir: string): boolean {
  if (!dir) {
    return true
  }
  const start = path.resolve(dir)
  let cur = start
  // Cap the climb so a pathological path can't loop unbounded.
  for (let i = 0; i < 64; i += 1) {
    if (existsSync(sharedConfigKeelPath(cur))) {
      return true
    }
    if (existsSync(path.join(cur, '.git'))) {
      // Repo root reached without a keel config → a non-keel repo.
      return false
    }
    const parent = path.dirname(cur)
    if (parent === cur) {
      break
    }
    cur = parent
  }
  // No repo marker anywhere above `dir`. A session-scratchpad / temp working
  // draft is not keel source, so resolve it NON-keel — that keeps a
  // keel-only convention guard from firing on a draft the model stages there
  // for another repo. (A keel worktree that lives under a temp dir already
  // returned true above via its `.config/vowen/`, and a plain `/tmp` worktree
  // has no scratch marker.) Any OTHER undeterminable path fails safe TO keel
  // so a guard keeps enforcing rather than going quiet.
  return !isEphemeralPath(start)
}
