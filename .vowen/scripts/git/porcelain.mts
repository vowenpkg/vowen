/**
 * @file Shared `gitPorcelain` helper — an UNTRIMMED `git status --porcelain`
 *   read. The local `spawnSync` default `stdioString:true` trims leading
 *   whitespace from stdout, which eats the status-space in porcelain's two-char
 *   status column (a ` M path` first line becomes `M path`, shifting every
 *   parsed field by one char and corrupting the result). This helper uses
 *   `stdioString: false` to get a raw Buffer, stringifies without trim, and
 *   returns the untrimmed string ready for `parsePorcelain`.
 */

import path from 'node:path'

// Callers are sync check scripts needing a one-shot status read before git ops.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sync helper
import { gitSync } from './exec.mts'
import {
  getActiveGitDispatchCache,
  resolveGitCheckoutFs,
} from './fs-checkout.mts'

export interface PorcelainEntry {
  /**
   * Two-char porcelain status (e.g. `' M'`, `'??'`, `'R '`).
   */
  readonly status: string
  /**
   * Repo-relative path (rename entries resolve to the NEW path).
   */
  readonly path: string
}

export interface GitPorcelainResult {
  readonly ok: boolean
  /**
   * Untrimmed stdout from `git status --porcelain`.
   */
  readonly raw: string
  readonly entries: PorcelainEntry[]
}

/**
 * Run `git status --porcelain [--untracked-files=all]` in `cwd` and return the
 * raw output + parsed entries. The raw Buffer is stringified WITHOUT trim so
 * leading-space status chars (e.g. ` M` for worktree-modified) survive.
 *
 * Options:
 *
 * - `noRenames` — return a rename as separate deletion and addition entries.
 * - `untrackedAll` — pass `--untracked-files=all`; expands new directories to
 *   individual file entries instead of collapsing to `?? dir/`.
 */
const UNTRACKED_DIR_LINE_RE = /^\?\? .+\/"?\r?$/mu
const RENAME_OR_COPY_LINE_RE = /^(?:[RC].|.[RC]) /mu
const UNTRACKED_ANY_LINE_RE = /^\?\? /mu

function lookupCachedPorcelain(
  cache: Map<string, unknown>,
  canonicalCwd: string,
  noRenames: boolean,
  untrackedAll: boolean,
): GitPorcelainResult | undefined {
  const exactKey = `${canonicalCwd}|${noRenames ? 1 : 0}|${untrackedAll ? 1 : 0}`
  if (cache.has(exactKey)) {
    return cache.get(exactKey) as GitPorcelainResult
  }
  const base = cache.get(`${canonicalCwd}|0|0`) as
    | GitPorcelainResult
    | undefined
  if (base?.ok) {
    const untrackedSafe = !untrackedAll || !UNTRACKED_DIR_LINE_RE.test(base.raw)
    const renameSafe = !noRenames || !RENAME_OR_COPY_LINE_RE.test(base.raw)
    if (untrackedSafe && renameSafe) {
      return base
    }
  }
  const full = cache.get(`${canonicalCwd}|0|1`) as
    | GitPorcelainResult
    | undefined
  if (full?.ok) {
    const untrackedSafe = untrackedAll || !UNTRACKED_ANY_LINE_RE.test(full.raw)
    const renameSafe = !noRenames || !RENAME_OR_COPY_LINE_RE.test(full.raw)
    if (untrackedSafe && renameSafe) {
      return full
    }
  }
  return undefined
}

export function gitPorcelain(
  cwd: string,
  options: {
    noRenames?: boolean | undefined
    untrackedAll?: boolean | undefined
  } = {},
): GitPorcelainResult {
  const opts = { __proto__: null, ...options } as typeof options
  const noRenames = Boolean(opts.noRenames)
  const untrackedAll = Boolean(opts.untrackedAll)
  const cache = getActiveGitDispatchCache()
  const canonicalCwd = cache
    ? (resolveGitCheckoutFs(cwd)?.root ?? path.resolve(cwd))
    : ''
  if (cache) {
    const hit = lookupCachedPorcelain(
      cache.porcelain,
      canonicalCwd,
      noRenames,
      untrackedAll,
    )
    if (hit) {
      return hit
    }
  }
  const args = ['status', '--porcelain']
  if (noRenames) {
    args.push('--no-renames')
  }
  if (untrackedAll) {
    args.push('--untracked-files=all')
  }
  // stdioString:false → raw Buffer stdout, NOT a trimmed string.
  // `git status --porcelain` encodes the staged/unstaged state in the FIRST
  // two columns; the unstaged form starts with a space (' M path'). The
  // default (stdioString:true) trims leading whitespace, eating
  // that leading space on the first line and shifting every parsed path left
  // by one char. Read raw and stringify ourselves.
  const r = gitSync(args, {
    cwd,
    stdioString: false,
    timeout: 60_000,
  })
  const ok = r.status === 0
  const stdout = String(r.stdout ?? '')
  const result: GitPorcelainResult = {
    ok,
    raw: ok ? stdout : '',
    entries: ok ? parsePorcelain(stdout) : [],
  }
  if (cache) {
    cache.porcelain.set(
      `${canonicalCwd}|${noRenames ? 1 : 0}|${untrackedAll ? 1 : 0}`,
      result,
    )
  }
  return result
}

/**
 * Parse the untrimmed output of `git status --porcelain` into discrete entries.
 * Rename entries (`R old -> new`) resolve to the NEW path. Pure; no I/O.
 *
 * The two-char status at columns 0–1 is preserved verbatim. Example inputs:
 * ` M src/foo.mts`   → `{ status: ' M', path: 'src/foo.mts' }`
 * `?? scripts/x.mts` → `{ status: '??', path: 'scripts/x.mts' }`
 * `R  old.mts -> new.mts` → `{ status: 'R ', path: 'new.mts' }`
 */
export function parsePorcelain(out: string): PorcelainEntry[] {
  const entries: PorcelainEntry[] = []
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
    entries.push({ status, path: filePath })
  }
  return entries
}
