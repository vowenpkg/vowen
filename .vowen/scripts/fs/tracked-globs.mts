/**
 * @file Gitignore- and submodule-aware file collector for the vowen checks and
 *   FS-walkers. `collectTrackedFiles` globs a repo for the requested patterns
 *   and keeps only the git-TRACKED matches, so a walk never reports (or even
 *   descends into) a gitignored tree or a git-submodule mount: the reference
 *   submodules under `upstream/`, `node_modules/`, build/cache output, and any
 *   path a repo's own `.gitignore` excludes.
 *   Why the tracked-set intersection is the correct filter: `globSync` honors
 *   only its static `ignore` list, and npm-packlist's `defaultIgnore` covers
 *   `node_modules`/`.git` but NOT `upstream/` or a repo-specific `.gitignore`
 *   entry — so a bare `globSync(['**\/package.json'])` picks up e.g.
 *   `upstream/actions-checkout/package.json`. Git, by contrast, never tracks an
 *   ignored path and lists a submodule as a single gitlink (never its
 *   contents), so `git ls-files` IS exactly "the tree minus gitignored minus
 *   submodule-internal". Intersecting the glob matches with that set gets the
 *   exclusion right by construction, using git's own ignore engine instead of a
 *   reimplemented `.gitignore` parser or a hand-maintained skip list.
 *   The glob still runs, preserving each caller's pattern + `dot` scope, with
 *   `defaultIgnore` and the submodule mounts spread into `ignore` so the walk
 *   skips the big trees up front instead of collecting-then-discarding them.
 *   When the tracked set is empty (a non-git directory — e.g. a `mkdtemp` unit
 *   fixture) the intersection is skipped and the glob result stands, so tests
 *   over a fixture tree keep working.
 *   The intersection has one failure mode worth naming: it can drop EVERY
 *   match and hand back an empty array, which reads downstream as "clean tree"
 *   rather than "scanned nothing". That is not hypothetical — a thin member
 *   gitignores its whole hydrated payload, so a payload scan there went 815 →
 *   0 and passed. Callers that ENUMERATE INPUTS opt into `expectMatches` so a
 *   total wipe throws `EmptyAfterTrackedIntersectionError` rather than
 *   returning clean, and a caller that means to read an ignored tree says so
 *   with `includeIgnored`.
 */

import { globSync, statSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '../paths/normalize.mts'
import { spawn } from '../process/child-process.mts'

const defaultIgnore = [
  '**/.git',
  '**/.npmrc',
  '**/node_modules',
  '**/.DS_Store',
  '**/.gitignore',
  '**/.hg',
  '**/.lock-wscript',
  '**/.npmignore',
  '**/.svn',
  '**/.wafpickle-*',
  '**/.*.swp',
  '**/._*/**',
  '**/archived-packages/**',
  '**/build/config.gypi',
  '**/CVS',
  '**/npm-debug.log',
  '**/*.orig',
  '**/.env',
  '**/.eslintcache',
  '**/.nvm',
  '**/.tap',
  '**/.vscode',
  '**/*.tsbuildinfo',
  '**/Thumbs.db',
  '**/bower_components',
]

async function submodulePaths(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await spawn(
      'git',
      ['config', '--file', '.gitmodules', '--get-regexp', 'path'],
      { cwd, stdioString: true },
    )
    return String(stdout)
      .split('\n')
      .flatMap(line => {
        const index = line.indexOf(' ')
        return index < 0 ? [] : [normalizePath(line.slice(index + 1).trim())]
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * Nested git worktrees, the vowen convention path for agent branch checkouts.
 * These must be pruned UP FRONT, before the glob walks them, for two reasons a
 * post-hoc tracked-set intersection cannot cover:
 *
 * 1. They are a different branch's checkout. Their files are not this checkout's
 *    source, so reporting a finding against them blames the wrong tree.
 * 2. Each carries its own `node_modules`, and a `pnpm workspace` package that
 *    depends on its own parent links back to the package root — e.g.
 *    `<pkg>/test/node_modules/@scope/<pkg> -> ../../..`. A walker that follows
 *    symlinks recurses through that cycle until the path exceeds the OS limit
 *    and `scandir` throws ENAMETOOLONG, killing the whole check.
 */
const NESTED_WORKTREE_IGNORE = ['**/.claude/worktrees/**']

export interface CollectTrackedFilesConfig {
  /**
   * The repo, or subtree, root the patterns and the git query resolve against.
   */
  readonly cwd: string
  /**
   * Return absolute paths instead of `cwd`-relative ones.
   *
   * @default false
   */
  readonly absolute?: boolean | undefined
  /**
   * Match dotfiles and dot-directories. Omitted follows the `globSync` default
   * (off), so a caller keeps its existing scope unless it opts in.
   */
  readonly dot?: boolean | undefined
  /**
   * Extra ignore globs, merged after `defaultIgnore` + the submodule mounts.
   */
  readonly ignore?: readonly string[] | undefined
  /**
   * Keep gitignored matches: glob, apply the static ignores, and SKIP the
   * tracked-set intersection.
   *
   * Set this when the tree being scanned is legitimately gitignored but is
   * still the caller's to check. The case that matters vowen-wide: a THIN
   * member gitignores its whole hydrated payload, so `scripts/vowen` is real,
   * present, and untracked there. A check that reads it must opt in or it
   * sees nothing.
   *
   * @default false
   */
  readonly includeIgnored?: boolean | undefined
  /**
   * Treat "matched on disk, kept nothing" as an error instead of an empty
   * result. Set by callers that ENUMERATE INPUTS, where an empty list means
   * the check read nothing and passed vacuously.
   *
   * Not the default, and the counterexample is instructive: `sources-are-mts`
   * globs for `.ts` files to FIND VIOLATIONS, so empty is its pass condition.
   * In a thin member the gitignored payload contains `.ts` files, so a
   * default-throw would fire on a clean repo every time. The helper cannot
   * tell "found no violations" from "scanned nothing" — only the caller knows
   * which its empty means, so the caller says.
   *
   * @default false
   */
  readonly expectMatches?: boolean | undefined
}

/**
 * Thrown when every globbed match was dropped by the tracked-set intersection.
 *
 * This is the silent no-op the intersection can cause: the files ARE on disk,
 * the patterns DID match, and the check still reports a clean tree because git
 * does not track any of them. Measured in a thin member: a payload scan went
 * from 815 matches to 0 and the check passed, having read nothing.
 *
 * A check that means to scan an ignored tree says so with `includeIgnored`.
 * One that does not is looking at the wrong path, so this is a bug either way
 * and better raised than returned as an empty array.
 */
export class EmptyAfterTrackedIntersectionError extends Error {
  readonly patterns: readonly string[]
  readonly droppedCount: number
  readonly sample: readonly string[]

  constructor(
    patterns: readonly string[],
    dropped: readonly string[],
    cwd: string,
  ) {
    const sample = dropped.slice(0, 3)
    super(
      `collectTrackedFiles matched ${dropped.length} file(s) under ${cwd} ` +
        `for ${JSON.stringify(patterns)}, and git tracks none of them, so ` +
        `the result is empty and the caller would scan nothing. ` +
        `Dropped e.g. ${sample.join(', ')}. ` +
        `If this tree is meant to be gitignored (a thin member's hydrated ` +
        `payload is), pass includeIgnored: true. Otherwise the patterns or ` +
        `the cwd are wrong.`,
    )
    this.name = 'EmptyAfterTrackedIntersectionError'
    this.patterns = patterns
    this.droppedCount = dropped.length
    this.sample = sample
  }
}

/**
 * The repo-root-relative, forward-slash paths git tracks under `cwd`. Reads
 * `git ls-files -z` (NUL-delimited, so paths with odd characters survive
 * untouched). Empty on any failure — a non-git directory or a missing git
 * binary — so callers fail open to the glob result, the vowen convention for
 * these porcelain reads.
 */
async function listTrackedFiles(cwd: string): Promise<string[]> {
  let stdout: Buffer | string | undefined
  try {
    const result = (await spawn('git', ['ls-files', '-z'], {
      cwd,
      stdioString: false,
    })) as { stdout?: Buffer | string | undefined }
    stdout = result.stdout
  } catch {
    return []
  }
  const text =
    typeof stdout === 'string' ? stdout : stdout ? stdout.toString('utf8') : ''
  const paths: string[] = []
  const entries = text.split('\0')
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (entry) {
      paths.push(normalizePath(entry))
    }
  }
  return paths
}

/**
 * Glob `patterns` under `options.cwd` and keep only the git-tracked matches,
 * dropping gitignored paths and git-submodule contents. See the file header for
 * the why. Returns `cwd`-relative forward-slash paths (or absolute when
 * `options.absolute` is set), in `globSync` order.
 */
export async function collectTrackedFiles(
  patterns: readonly string[],
  config: CollectTrackedFilesConfig,
): Promise<string[]> {
  const cfg = { __proto__: null, ...config } as CollectTrackedFilesConfig
  const { absolute = false, cwd } = cfg
  const submoduleMounts = await submodulePaths(cwd)
  const ignore = [
    ...defaultIgnore,
    ...NESTED_WORKTREE_IGNORE,
    ...submoduleMounts.map(mount => `${mount}/**`),
    ...(cfg.ignore ?? []),
  ]
  const candidates = [
    ...globSync([...patterns], { cwd, exclude: ignore }),
  ].filter(candidate => {
    try {
      return !statSync(path.join(cwd, candidate)).isDirectory()
    } catch {
      return false
    }
  })
  const tracked = cfg.includeIgnored ? [] : await listTrackedFiles(cwd)
  // A non-git directory (e.g. a mkdtemp fixture) yields no tracked set; fall
  // back to the glob result so the static ignore + submodule mounts still apply.
  const trackedSet = tracked.length ? new Set(tracked) : undefined
  const result: string[] = []
  const dropped: string[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const normalized = normalizePath(candidates[i]!)
    if (trackedSet && !trackedSet.has(normalized)) {
      dropped.push(normalized)
      continue
    }
    result.push(
      absolute ? normalizePath(path.join(cwd, normalized)) : normalized,
    )
  }
  // Matched on disk, kept nothing: this caller enumerates inputs, so it is
  // about to scan an empty list and report clean. Say so instead. A glob that
  // matched nothing at all is fine and stays silent — only a TOTAL wipe by the
  // intersection is the bug.
  if (cfg.expectMatches && !result.length && dropped.length) {
    throw new EmptyAfterTrackedIntersectionError(patterns, dropped, cwd)
  }
  return result
}
