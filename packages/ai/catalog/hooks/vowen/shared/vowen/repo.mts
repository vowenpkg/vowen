import { sharedConfigVowenPath } from '../../../../../../../.vowen/scripts/paths/util.mts'
/**
 * @file Detect whether an edited file belongs to a VOWEN-MANAGED repo. Vowen
 *   edit-time guards that merely mirror a vowen LINT RULE (logger over console,
 *   function declarations over arrow consts, `import type`, …) must not fire on
 *   a non-vowen sibling repo: those repos run their own toolchain (biome,
 *   eslint, whatever) and the vowen conventions simply don't apply there, so a
 *   vowen session editing a non-vowen repo would otherwise demand `oxlint`
 *   opt-out comments in code that isn't vowen-linted at all. A repo is
 *   vowen-managed iff its root carries `.config/` (the synced vowen
 *   oxlint/oxfmt config tree — present in every vowen member, absent in
 *   non-vowen repos). Detection walks up from the file to the first `.git` repo
 *   root. FAIL-SAFE: when the repo can't be determined (no `.git` found before
 *   the filesystem root), assume vowen-managed so a guard keeps enforcing
 *   rather than silently going quiet. EXCEPTION: a session-scratchpad / temp
 *   working draft (`isEphemeralPath` — under a temp root AND carrying a
 *   `scratchpad/` or `claude-<uid>/` marker) is never vowen source, so it
 *   resolves NON-vowen, not fail-safe-to-vowen. A plain `/tmp` repo worktree
 *   (CI runner, `git worktree`) has no scratch marker, so it still fails safe.
 *   Security / safety guards, secret content, personal paths, git-state, must
 *   NOT use this — they apply everywhere, so they don't opt into the vowen
 *   skip.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { isEphemeralPath } from '../ephemeral-path.mts'

/**
 * True when `filePath` lives inside a vowen-managed repo (root has
 * `.config/`). Confidently false only when a `.git` repo root is reached
 * with no `.config/`. Undeterminable → true, fail toward enforcement.
 */
export function isVowenManagedPath(filePath: string): boolean {
  if (!filePath) {
    return true
  }
  return isVowenManagedDir(path.dirname(path.resolve(filePath)))
}

/**
 * True when `dir`, or an ancestor, is the root of a vowen-managed repo
 * (`.config/`). Confidently false only when a `.git` repo root is
 * reached with no `.config/`. Undeterminable → true (fail toward
 * enforcement). Used by Bash lint/tooling guards to skip commands whose
 * working directory is a non-vowen repo.
 */
export function isVowenManagedDir(dir: string): boolean {
  if (!dir) {
    return true
  }
  const start = path.resolve(dir)
  let cur = start
  // Cap the climb so a pathological path can't loop unbounded.
  for (let i = 0; i < 64; i += 1) {
    if (existsSync(sharedConfigVowenPath(cur))) {
      return true
    }
    if (existsSync(path.join(cur, '.git'))) {
      // Repo root reached without a vowen config → a non-vowen repo.
      return false
    }
    const parent = path.dirname(cur)
    if (parent === cur) {
      break
    }
    cur = parent
  }
  // No repo marker anywhere above `dir`. A session-scratchpad / temp working
  // draft is not vowen source, so resolve it NON-vowen — that keeps a
  // vowen-only convention guard from firing on a draft the model stages there
  // for another repo. (A vowen worktree that lives under a temp dir already
  // returned true above via its `.config/`, and a plain `/tmp` worktree
  // has no scratch marker.) Any OTHER undeterminable path fails safe TO vowen
  // so a guard keeps enforcing rather than going quiet.
  return !isEphemeralPath(start)
}
