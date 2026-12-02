/*
 * @file Repo-ROOT anchoring for hook runtime state. Every dep-0 store a hook
 *   writes lives at `<repo root>/.cache/vowen/<name>/` — exactly one store
 *   per checkout, per the runtime-state doctrine.
 *
 *   The dirs hooks are handed are NOT repo roots. A hook payload's `cwd`, the
 *   agent-provided `CLAUDE_PROJECT_DIR`, and `process.cwd()` all point
 *   wherever the caller happened to
 *   stand — and under the vowen that is routinely `template/base/universal`, since
 *   the walk-up starts at this file's own location and the hook tree is
 *   mirrored there. Joining `.cache/` onto such a dir scatters a second
 *   store per caller — and one of them lands inside `template/base/universal/`, the
 *   sync payload, where the next sync reads it as vowen-owned content.
 *
 *   Resolving the git toplevel first collapses all of those inputs onto the
 *   one real root. Non-git consumers still work: when git cannot answer, the
 *   input dir is returned unchanged.
 */

import { statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGitCheckoutFs } from '../../../../../../../.vowen/scripts/git/fs-checkout.mts'

/**
 * The directory to probe from, given a directory, a file path, or a
 * `file://` URL.
 *
 * Callers overwhelmingly have `import.meta.url` or `__filename` rather than a
 * directory. Requiring each to wrap it in `path.dirname(fileURLToPath(...))`
 * put that boilerplate at every call site, and forgetting it was silent: git
 * cannot run with a file as its cwd, so the probe failed and the fallback
 * returned the FILE path as if it were the repo root.
 */
function toProbeDir(target: string): string {
  const asPath = target.startsWith('file://') ? fileURLToPath(target) : target
  try {
    return statSync(asPath).isDirectory() ? asPath : path.dirname(asPath)
  } catch {
    // Missing path: treat a extension-bearing last segment as a file, so a
    // deleted module still probes its containing directory.
    return path.extname(asPath) ? path.dirname(asPath) : asPath
  }
}

// One `git rev-parse` per distinct input dir. Hooks run on every tool call and
// a store path is resolved several times per run, so the probe is memoized for
// the process lifetime; a checkout's toplevel does not move mid-process.
const REPO_ROOT_CACHE = new Map<string, string>()

/**
 * The git toplevel containing `target`, falling back to its directory when git
 * cannot answer: not a repo, git unavailable, path missing. Anchor every
 * `.cache/vowen/...` store path on this, never on the raw dir.
 *
 * `target` may be a directory, a file path, or a `file://` URL, so
 * `resolveRepoRoot(import.meta.url)` is the normal call.
 */
export function resolveRepoRoot(target: string): string {
  const cached = REPO_ROOT_CACHE.get(target)
  if (cached !== undefined) {
    return cached
  }
  const dir = toProbeDir(target)
  const top = resolveGitCheckoutFs(dir)?.root
  const root = top || dir
  // Keyed on the caller's original string, so a file path and its directory
  // each memoize without one masking the other.
  REPO_ROOT_CACHE.set(target, root)
  return root
}

/**
 * The checkout THIS hook run is operating in.
 *
 * Every hook needs this and none of them should derive it themselves. Guards
 * and nudges are both hooks, so the answer belongs here rather than beside
 * whichever one needed it first: four hooks each wrote
 * `CLAUDE_PROJECT_DIR ?? process.cwd()` with its own lint suppression, which
 * is four chances to disagree about what "the repo" means.
 *
 * Anchored on this FILE, then walked up to the git toplevel. The hook tree is
 * installed into the checkout it guards, so its own location always names that
 * checkout, and a call from a subdirectory and a call from the root agree.
 *
 * This is what makes the hooks harness-agnostic. `CLAUDE_PROJECT_DIR` is set
 * by one harness; under OpenCode or Codex it is absent, so the old
 * `CLAUDE_PROJECT_DIR ?? process.cwd()` idiom fell through to the working
 * directory in exactly the harnesses that needed it most - and a hook is
 * invoked from wherever the operator stood. A file anchor asks no harness for
 * anything.
 *
 * `anchor` is REQUIRED and is where to start the walk. Pass
 * `payload.cwd ?? import.meta.url`: every harness sends the directory the tool
 * call came from, so it names the right checkout even when several are open at
 * once, and walking it up to the toplevel means a call from a subdirectory
 * still lands on the root. The caller picks its own fallback because only the
 * caller knows what it has; a default here would be this file guessing on
 * behalf of a hook that had a better answer available.
 *
 * An empty anchor throws rather than probing `''`, which resolves to the
 * process working directory and hands back a root nobody asked for.
 *
 * A test passes a scratch checkout here. That is a parameter rather than an
 * env var on purpose: a test that sets an env var also tests that the env var
 * is read, and reading one is what this function stopped doing.
 */
export function hookRepoRoot(anchor: string): string {
  if (anchor.trim() === '') {
    throw new Error(
      'hookRepoRoot: empty anchor. where: the calling hook. saw: an empty string; wanted a directory, file path, or file:// URL. fix: pass `payload.cwd ?? import.meta.url`.',
    )
  }
  return resolveRepoRoot(anchor)
}
