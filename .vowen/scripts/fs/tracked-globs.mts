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

import {
  existsSync,
  globSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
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

const REPO_SNAPSHOT_KEY = Symbol.for('vowen.check.repoSnapshot')

interface SharedRepoSnapshot {
  readonly root: string
  readonly trackedFiles: readonly string[]
  readonly recordGlobRead?: (
    patterns: readonly string[],
    matched: readonly string[],
  ) => void
}

function getSharedTrackedFiles(cwd: string): readonly string[] | undefined {
  const snap = (globalThis as Record<PropertyKey, unknown>)[
    REPO_SNAPSHOT_KEY
  ] as SharedRepoSnapshot | undefined
  if (!snap) {
    return undefined
  }
  if (path.resolve(cwd) === snap.root) {
    return snap.trackedFiles
  }
  return undefined
}

function recordSharedGlobRead(
  cwd: string,
  patterns: readonly string[],
  matched: readonly string[],
): void {
  const snap = (globalThis as Record<PropertyKey, unknown>)[
    REPO_SNAPSHOT_KEY
  ] as SharedRepoSnapshot | undefined
  if (snap && snap.recordGlobRead && path.resolve(cwd) === snap.root) {
    snap.recordGlobRead(patterns, matched)
  }
}

function parseGitIndexTrackedPaths(buf: Buffer): string[] | undefined {
  if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'DIRC') {
    return undefined
  }
  const version = buf.readUInt32BE(4)
  if (version !== 2 && version !== 3) {
    return undefined
  }
  const count = buf.readUInt32BE(8)
  let offset = 12
  const paths: string[] = []
  let prev = ''
  for (let i = 0; i < count; i += 1) {
    if (offset + 62 > buf.length) {
      return undefined
    }
    const entryStart = offset
    const flags = buf.readUInt16BE(offset + 60)
    offset += 62
    if (version === 3 && (flags & 0x40_00) !== 0) {
      if (offset + 2 > buf.length) {
        return undefined
      }
      offset += 2
    }
    const nul = buf.indexOf(0, offset)
    if (nul < 0) {
      return undefined
    }
    const rel = buf.toString('utf8', offset, nul)
    offset = nul + 1
    offset += (8 - ((offset - entryStart) & 7)) & 7
    if (rel && rel !== prev) {
      paths.push(rel)
      prev = rel
    }
  }
  return paths
}

function tryReadGitIndexTrackedPaths(cwd: string): string[] | undefined {
  const gitPath = path.join(cwd, '.git')
  if (!existsSync(gitPath)) {
    return undefined
  }
  try {
    if (!statSync(gitPath).isDirectory()) {
      return undefined
    }
    const indexPath = path.join(gitPath, 'index')
    if (!existsSync(indexPath)) {
      return undefined
    }
    return parseGitIndexTrackedPaths(readFileSync(indexPath))
  } catch {
    return undefined
  }
}

/**
 * The repo-root-relative, forward-slash paths git tracks under `cwd`. Reads
 * the shared worker snapshot or `.git/index` directly when available, falling
 * back to `git ls-files -z`. Empty on any failure — a non-git directory or a
 * missing git binary — so callers fail open to the glob result.
 */
async function listTrackedFiles(cwd: string): Promise<readonly string[]> {
  const shared = getSharedTrackedFiles(cwd)
  if (shared) {
    return shared
  }
  const direct = tryReadGitIndexTrackedPaths(cwd)
  if (direct) {
    return direct
  }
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

function expandExcludePatterns(patterns: readonly string[]): readonly string[] {
  const expanded: string[] = []
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const raw = patterns[i]!
    const normalized =
      raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw
    expanded.push(normalized)
    if (!normalized.endsWith('/**')) {
      expanded.push(`${normalized}/**`)
    }
  }
  return expanded
}

// Compiled equivalent of `defaultIgnore` + `NESTED_WORKTREE_IGNORE` for fast
// O(1) filtering of tracked POSIX paths in `filterTrackedMatches`.
const DEFAULT_EXCLUDE_RE =
  /(?:^|\/)(?:(?:\.git|\.npmrc|node_modules|\.DS_Store|\.gitignore|\.hg|\.lock-wscript|\.npmignore|\.svn|\.wafpickle-[^/]*|\.[^/]*\.swp|build\/config\.gypi|CVS|npm-debug\.log|[^/]*\.orig|\.env|\.eslintcache|\.nvm|\.tap|\.vscode|[^/]*\.tsbuildinfo|Thumbs\.db|bower_components)(?:\/|$)|(?:\._[^/]*|archived-packages|\.claude\/worktrees)\/)/

function matchesAnyGlob(
  filePath: string,
  patterns: readonly string[],
): boolean {
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    if (path.posix.matchesGlob(filePath, patterns[i]!)) {
      return true
    }
  }
  return false
}

function isExistingNonDirectory(absPath: string): boolean {
  try {
    return !statSync(absPath).isDirectory()
  } catch {
    return false
  }
}

const EXACT_BASENAME_GLOB_RE = /^\*\*\/[^*?{}[\]/]+$/

function extractExactBasenameTargets(
  patterns: readonly string[],
): ReadonlySet<string> | undefined {
  if (patterns.length === 0) {
    return undefined
  }
  const names = new Set<string>()
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const pattern = patterns[i]!
    if (!EXACT_BASENAME_GLOB_RE.test(pattern)) {
      return undefined
    }
    names.add(pattern.slice(3))
  }
  return names
}

const SIMPLE_DIR_IGNORE_RE = /^\*\*\/([^/*?{}[\]]+)(?:\/\*\*)?$/
const LITERAL_PREFIX_IGNORE_RE = /^([^*?{}[\]]+?)(?:\/\*\*)?$/

function splitDirExcludePatterns(patterns: readonly string[]): {
  readonly complexExclude: readonly string[]
  readonly skipDirNames: ReadonlySet<string>
  readonly skipExactPaths: ReadonlySet<string>
} {
  const skipDirNames = new Set<string>()
  const skipExactPaths = new Set<string>()
  const complexExclude: string[] = []
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const raw = patterns[i]!
    const normalized =
      raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw
    const simple = SIMPLE_DIR_IGNORE_RE.exec(normalized)
    if (simple) {
      skipDirNames.add(simple[1]!)
      continue
    }
    const literal = LITERAL_PREFIX_IGNORE_RE.exec(normalized)
    if (literal) {
      skipExactPaths.add(literal[1]!)
      continue
    }
    const stripped = normalized.endsWith('/**')
      ? normalized.slice(0, -3)
      : normalized
    complexExclude.push(stripped)
    if (!normalized.endsWith('/**')) {
      complexExclude.push(`${normalized}/**`)
    } else {
      complexExclude.push(normalized)
    }
  }
  return { complexExclude, skipDirNames, skipExactPaths }
}

function walkExactBasenames(
  cwd: string,
  targetNames: ReadonlySet<string>,
  ignore: readonly string[],
  dot: boolean,
): string[] {
  const { complexExclude, skipDirNames, skipExactPaths } =
    splitDirExcludePatterns(ignore)
  const out: string[] = []
  const stack: Array<{ abs: string; rel: string }> = [{ abs: cwd, rel: '' }]
  while (stack.length > 0) {
    const { abs, rel } = stack.pop()!
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      const { name } = entry
      if (!dot && name.startsWith('.')) {
        continue
      }
      const childRel = rel ? `${rel}/${name}` : name
      if (entry.isDirectory()) {
        if (
          !skipDirNames.has(name) &&
          !skipExactPaths.has(childRel) &&
          !matchesAnyGlob(childRel, complexExclude)
        ) {
          stack.push({ abs: path.join(abs, name), rel: childRel })
        }
        continue
      }
      if (
        entry.isFile() &&
        targetNames.has(name) &&
        !skipExactPaths.has(childRel) &&
        !matchesAnyGlob(childRel, complexExclude)
      ) {
        out.push(childRel)
      }
    }
  }
  return out
}

async function collectDiskGlobCandidates(
  patterns: readonly string[],
  cwd: string,
  extraIgnore: readonly string[],
  dot: boolean,
): Promise<string[]> {
  const submoduleMounts = await submodulePaths(cwd)
  const ignore = [
    ...defaultIgnore,
    ...NESTED_WORKTREE_IGNORE,
    ...submoduleMounts.map(mount => `${mount}/**`),
    ...extraIgnore,
  ]
  const exactTargets = extractExactBasenameTargets(patterns)
  if (exactTargets) {
    return walkExactBasenames(cwd, exactTargets, ignore, dot)
  }
  const candidates = globSync([...patterns], { cwd, exclude: ignore })
  const out: string[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    if (isExistingNonDirectory(path.join(cwd, candidate))) {
      out.push(normalizePath(candidate))
    }
  }
  return out
}

function filterTrackedMatches(
  tracked: readonly string[],
  patterns: readonly string[],
  extraIgnore: readonly string[],
  cwd: string,
  absolute: boolean,
  dot: boolean,
): string[] {
  const expandedExtra = extraIgnore.length
    ? expandExcludePatterns(extraIgnore)
    : undefined
  const exactTargets = dot ? extractExactBasenameTargets(patterns) : undefined
  const result: string[] = []
  for (let i = 0, { length } = tracked; i < length; i += 1) {
    const filePath = tracked[i]!
    const matched = exactTargets
      ? exactTargets.has(path.posix.basename(filePath))
      : matchesAnyGlob(filePath, patterns)
    if (!matched) {
      continue
    }
    if (
      DEFAULT_EXCLUDE_RE.test(filePath) ||
      (expandedExtra && matchesAnyGlob(filePath, expandedExtra))
    ) {
      continue
    }
    if (!isExistingNonDirectory(path.join(cwd, filePath))) {
      continue
    }
    result.push(absolute ? normalizePath(path.join(cwd, filePath)) : filePath)
  }
  return result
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
  const { absolute = false, cwd, dot = false } = cfg
  const extraIgnore = cfg.ignore ?? []
  const tracked = cfg.includeIgnored ? [] : await listTrackedFiles(cwd)
  if (tracked.length > 0) {
    const result = filterTrackedMatches(
      tracked,
      patterns,
      extraIgnore,
      cwd,
      absolute,
      dot,
    )
    if (result.length > 0 || !cfg.expectMatches) {
      recordSharedGlobRead(cwd, patterns, result)
      return result
    }
    const dropped = await collectDiskGlobCandidates(
      patterns,
      cwd,
      extraIgnore,
      dot,
    )
    if (dropped.length > 0) {
      throw new EmptyAfterTrackedIntersectionError(patterns, dropped, cwd)
    }
    return []
  }
  const candidates = await collectDiskGlobCandidates(
    patterns,
    cwd,
    extraIgnore,
    dot,
  )
  if (!absolute) {
    return candidates
  }
  return candidates.map(normalized => normalizePath(path.join(cwd, normalized)))
}
