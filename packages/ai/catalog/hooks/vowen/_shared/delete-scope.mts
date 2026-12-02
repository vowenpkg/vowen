/**
 * @file The scope a hook is allowed to delete in, and the refusal for
 *   everything else.
 *   THE HAZARD, MEASURED TWICE. A hook delete target is assembled from a
 *   resolved project dir plus a relative tail: `path.join(projectDir, rel)`.
 *   That collapses to `projectDir` itself the moment `rel` is `''`, and
 *   `resolveProjectPath` never returns empty precisely because it falls back to
 *   the CHECKOUT ROOT. So the collapse does not produce a harmless empty path,
 *   it produces the repo. This checkout was deleted twice in one session.
 *   ENV VARS ARE NOT A GUARANTEE. `CLAUDE_PROJECT_DIR` exists in Claude Code
 *   and does NOT exist in OpenCode, whose spawned shells carry only
 *   `OPENCODE_TERMINAL`. Any resolution that reads it must treat absence as
 *   normal, and no delete may depend on it having been set.
 *   THE RULE: a hook deletes inside a scratch or per-user state directory. It
 *   never deletes inside a git checkout. Runtime state belongs in one store
 *   anyway, so a hook that wants to remove repo-resident state is holding the
 *   wrong design, and a hook cannot ask the operator a question mid-run.
 *   Refusing and SAYING so is the closest a hook gets to asking.
 */

import { existsSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * The directories a hook may delete inside: the OS scratch dir and the
 * per-user state homes the vowen already sanctions for runtime state.
 */
export function deletableRoots(): readonly string[] {
  const home = os.homedir()
  return [
    os.tmpdir(),
    path.join(home, '.vowen'),
    path.join(home, '.claude'),
    path.join(home, '.cache'),
  ].map(dir => path.resolve(dir))
}

/**
 * True when `target` sits strictly BELOW one of the deletable roots.
 *
 * Strictly below, so a root itself is never deletable: removing the whole
 * scratch dir or the whole per-user store is the same class of accident as
 * removing the checkout.
 */
export function isDeletableScope(target: string): boolean {
  if (typeof target !== 'string' || target.trim() === '') {
    return false
  }
  const resolved = path.resolve(target.trim())
  const roots = deletableRoots()
  for (let i = 0, { length } = roots; i < length; i += 1) {
    const root = roots[i]!
    if (resolved !== root && resolved.startsWith(`${root}${path.sep}`)) {
      return true
    }
  }
  return false
}

/**
 * The checkout root at or above `from`, or undefined when there is none.
 */
export function enclosingCheckout(from: string): string | undefined {
  let dir = path.resolve(from)
  const { root } = path.parse(dir)
  while (dir !== root) {
    if (existsSync(path.join(dir, '.git'))) {
      return dir
    }
    dir = path.dirname(dir)
  }
  return undefined
}

/**
 * Why a hook must not delete `target`, or undefined when it may.
 *
 * WHAT THIS REFUSES, and what it deliberately does not. A named FILE inside a
 * checkout is fine: `broken-hook-detector` clears two pnpm state markers under
 * `node_modules/` to force a real re-link, and that recovery is the hook's
 * whole job. Removing a file can never take the repo with it.
 *
 * The refusals are the shapes that CAN:
 *
 * - An empty target, which deletes the directory it was joined onto
 * - A filesystem root
 * - A directory that holds `.git`, so it IS a checkout
 * - A directory that CONTAINS a checkout, so deleting it takes the checkout
 *
 * A directory outside every scratch and per-user store is refused too, because
 * a hook has no business removing a tree it cannot name a home for. Scratch and
 * per-user stores stay open: `isDeletableScope` names them.
 */
export function hookDeleteRefusal(target: string): string | undefined {
  if (typeof target !== 'string' || target.trim() === '') {
    return 'the target is empty, which deletes the directory it was joined onto'
  }
  const resolved = path.resolve(target.trim())
  if (resolved === path.parse(resolved).root) {
    return `the target is the filesystem root (${resolved})`
  }
  if (existsSync(path.join(resolved, '.git'))) {
    return `the target is a checkout root (${resolved})`
  }
  // A directory is the only shape that can carry a checkout away with it.
  if (!isDirectory(resolved)) {
    return undefined
  }
  const checkout = enclosingCheckout(resolved)
  if (checkout !== undefined && checkout !== resolved) {
    const rel = path.relative(resolved, checkout)
    if (rel !== '' && !rel.startsWith('..')) {
      return `the target contains the checkout at ${checkout}`
    }
  }
  return isDeletableScope(resolved)
    ? undefined
    : `the target is a directory outside every scratch and per-user store (${resolved})`
}

/**
 * True when `target` exists and is a directory. A missing path answers false,
 * so a delete of something already gone is never refused on shape.
 */
export function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory()
  } catch {
    return false
  }
}
