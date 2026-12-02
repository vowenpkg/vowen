/**
 * @file The refusal that stands between a computed delete target and a repo
 *   root. Every `safeDelete*` whose target is BUILT from a variable goes
 *   through here.
 *   `path.join(root, rel)` collapses to `root` whenever `rel` is `''` or `'.'`.
 *   That is not a hypothetical: a delete target assembled from a parsed patch
 *   key, a scan finding, or a manifest entry is empty exactly when the parse
 *   found nothing, and `existsSync` says TRUE for a repo root, so an
 *   existence check waves it through. The result is a checkout deleted with
 *   its `.git` directory.
 *   The allowed-directory check and cwd/ancestor check below remain explicit;
 *   no deletion is forced merely because it has passed the root refusal.
 *   Four refusals, all cheap and all before any I/O: an empty or dot target, a
 *   filesystem root, the current working directory or any ancestor of it, and
 *   any directory that looks like a repository root (it holds `.git`).
 *   Everything else deletes normally.
 *   The delegated operation names the base as an allowed root. Targets not
 *   contained by it remain subject to the cwd boundary.
 */

import { existsSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'

import { REPO_ROOT } from '../paths.mts'
import { getEnvValue } from '../paths/runtime.mts'

/**
 * The checkout root at or above `from`, or undefined when there is none.
 *
 * Walks UP, so a script running deep under `.vowen/scripts/` still names the
 * repo above it. Stops at the filesystem root.
 */
export function enclosingCheckoutRoot(from: string): string | undefined {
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
 * The checkouts a live agent session stands in, which no delete may take.
 *
 * WHY THE `.git` PROBE BELOW IS NOT ENOUGH. It refuses a target that HOLDS a
 * `.git` today. The delete that hurts is the one aimed at the host checkout
 * mid-session, and the host is exactly the directory whose `.git` the same
 * command is about to remove — the probe passes, then the session loses the
 * ground it stands on. Naming the session's own roots refuses that by identity
 * instead of by a probe of the thing being destroyed.
 *
 * Two sources, both stable: the harness variable a host exports to its children
 * (Claude Code sets `CLAUDE_PROJECT_DIR`) and `REPO_ROOT`, which is anchored on
 * this file rather than on wherever the host was launched. `process.cwd()` is
 * deliberately absent — `vowen/no-process-cwd-in-scripts-hooks` bans it here,
 * and a script that chdir'd into a scratch tree would otherwise stop protecting
 * the checkout it came from. Each source is walked up to its checkout root, and
 * a missing or unreadable one drops out silently.
 *
 * Env is read for ADDITIONAL refusals only, never to permit one, so a hostile
 * value can widen the refusal and can never narrow it.
 */
export function sessionCheckoutRoots(): readonly string[] {
  const roots = new Set<string>()
  const sources = [getEnvValue('CLAUDE_PROJECT_DIR'), REPO_ROOT]
  for (let i = 0, { length } = sources; i < length; i += 1) {
    const source = sources[i]
    if (typeof source !== 'string' || source.trim() === '') {
      continue
    }
    const root = enclosingCheckoutRoot(source)
    if (root !== undefined) {
      roots.add(root)
    }
  }
  return [...roots]
}

export function deleteTargetContainsPath(
  target: string,
  protectedPath: string,
  options?:
    | { path?: Pick<typeof path, 'relative' | 'isAbsolute'> | undefined }
    | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const pathApi = opts.path ?? path
  const relative = pathApi.relative(target, protectedPath)
  return !pathApi.isAbsolute(relative) && !relative.startsWith('..')
}

/**
 * Why a target is refused, or undefined when it is safe to delete. Pure apart
 * from the `.git` probe, so the verdict table is directly testable.
 */
export function deleteRefusalReason(
  target: string,
  options?: { base?: string | undefined } | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  if (typeof target !== 'string' || target.trim() === '') {
    return 'the target is empty — a path built from a failed parse deletes its base directory'
  }
  const trimmed = target.trim()
  if (trimmed === '.' || trimmed === '..') {
    return `the target is "${trimmed}" — a relative self/parent reference deletes the directory it was joined onto`
  }
  const resolved = path.resolve(trimmed)
  if (resolved === path.parse(resolved).root) {
    return `the target resolves to the filesystem root (${resolved})`
  }
  // Refused ahead of the base: a caller naming another base must still not be
  // able to delete the checkout the session is standing in.
  for (const root of sessionCheckoutRoots()) {
    if (resolved === root) {
      return `the target is a live session's checkout root (${resolved})`
    }
    if (deleteTargetContainsPath(resolved, root)) {
      return `the target contains a live session's checkout root (${root})`
    }
  }
  // The directory that must survive: this repo's root unless a caller names
  // another base (a sync target, a tmpdir fixture).
  const base = path.resolve(opts.base ?? REPO_ROOT)
  if (resolved === base) {
    return `the target resolves to the base directory itself (${resolved})`
  }
  if (deleteTargetContainsPath(resolved, base)) {
    // The base sits inside the target, so deleting it takes the base with it.
    return `the target is an ancestor of the base directory (${resolved})`
  }
  if (existsSync(path.join(resolved, '.git'))) {
    return `the target is a repository root — it holds .git (${resolved})`
  }
  return undefined
}

/**
 * Throw the four-ingredient refusal unless `target` is safe to delete.
 */
export function assertDeletableTarget(
  target: string,
  options?:
    | { base?: string | undefined; where?: string | undefined }
    | undefined,
): void {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const reason = deleteRefusalReason(target, { base: opts.base })
  if (reason === undefined) {
    return
  }
  throw new Error(
    'Refusing to delete a root-resolving path.\n' +
      `  Where: ${opts.where ?? 'a guarded safeDelete call site'}\n` +
      `  Saw:   ${JSON.stringify(target)} — ${reason}.\n` +
      '  Wanted: a target strictly BELOW the base directory and below any repo root.\n' +
      '  Fix:   the caller computed an empty or root-collapsing segment; refuse the\n' +
      '         delete upstream instead of joining it onto a base directory.',
  )
}

/**
 * The roots a guarded delete may reach into.
 *
 * `assertDeletableTarget` has already refused anything that resolves to a
 * root, so the remaining job is to tell the underlying delete that this base
 * is legitimate even when it sits outside the cwd - a tmp fixture tree, say.
 * Naming the base beats forcing: a target elsewhere still refuses.
 */
function allowedDirsFor(base: string | undefined): string[] {
  return [path.resolve(base ?? REPO_ROOT)]
}

/**
 * `safeDelete` behind the root refusal. Use for any target built from a
 * variable.
 */
export async function strictDelete(
  target: string,
  options?:
    | { base?: string | undefined; where?: string | undefined }
    | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  assertDeletableTarget(target, opts)
  const resolved = path.resolve(target)
  const cwd = path.resolve()
  if (isWithin(resolved, cwd)) {
    throw new Error(
      `Refusing to delete the current working directory or an ancestor: ${target}`,
    )
  }
  if (!allowedDirsFor(opts.base).some(root => isWithin(root, resolved))) {
    throw new Error(`Refusing to delete outside allowed directories: ${target}`)
  }
  await removeWithRetry(target)
}

/**
 * `safeDeleteSync` behind the root refusal. Use for any target built from a
 * variable.
 */
export function strictDeleteSync(
  target: string,
  options?:
    | { base?: string | undefined; where?: string | undefined }
    | undefined,
): void {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  assertDeletableTarget(target, opts)
  const resolved = path.resolve(target)
  const cwd = path.resolve()
  if (isWithin(resolved, cwd)) {
    throw new Error(
      `Refusing to delete the current working directory or an ancestor: ${target}`,
    )
  }
  if (!allowedDirsFor(opts.base).some(root => isWithin(root, resolved))) {
    throw new Error(`Refusing to delete outside allowed directories: ${target}`)
  }
  removeWithRetrySync(target)
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`))
  )
}

async function removeWithRetry(target: string): Promise<void> {
  let delay = 200
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 0 })
      return
    } catch (error) {
      if (attempt >= 3) {
        throw error
      }
      await new Promise(resolve => setTimeout(resolve, delay))
      delay *= 2
    }
  }
}

function removeWithRetrySync(target: string): void {
  let delay = 200
  for (let attempt = 0; ; attempt += 1) {
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 0 })
      return
    } catch (error) {
      if (attempt >= 3) {
        throw error
      }
      if (typeof SharedArrayBuffer !== 'undefined') {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
      }
      delay *= 2
    }
  }
}
