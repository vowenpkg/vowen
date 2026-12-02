/*
 * @file Shell command path attribution shared by peer-path guards.
 */

import path from 'node:path'

import { isVowenPackPayloadPath } from '../vowen/pack-payload.mts'

// Untracked-by-default path prefixes — kept in lock-step with
// dirty-worktree-stop-guard. Vendored / build-copied trees are
// expected to be dirty and are never "another agent's work".
export const UNTRACKED_BY_DEFAULT_PREFIXES = [
  'additions/source-patched/',
  'vendor/',
  'third_party/',
  'external/',
  'upstream/',
  'deps/',
  'pkg-node/',
]

export interface PeerPathsOptions {
  /**
   * Max age (ms) of a dirty path's mtime to count as peer.
   */
  readonly maxAgeMs?: number | undefined
  /**
   * Injectable clock for tests. Defaults to `Date.now()`.
   */
  readonly now?: number | undefined
}

export function isUntrackedByDefault(p: string): boolean {
  if (isVowenPackPayloadPath(p)) {
    return true
  }
  for (
    let i = 0, { length } = UNTRACKED_BY_DEFAULT_PREFIXES;
    i < length;
    i += 1
  ) {
    const prefix = UNTRACKED_BY_DEFAULT_PREFIXES[i]!
    if (p.startsWith(prefix)) {
      return true
    }
  }
  // Match a path segment ending in `-bundled` or `-vendored`: optional leading
  // slash or start-of-string, then one or more non-slash chars followed by
  // the literal suffix, then a slash or end-of-string. Covers both top-level
  // dirs (e.g. `node-bundled/`) and nested ones (`pkg/deps-vendored/file`).
  return /(?:^|\/)[^/]+-(?:bundled|vendored)(?:\/|$)/.test(p)
}

// git's global options that sit BEFORE the subcommand. `-C <dir>` and
// `-c <name>=<value>` take a value, the next token; the rest are flags. A
// session that runs the parallel-safe `git -C <repo> mv old new` form would
// otherwise be read as verb `-C`, skipped entirely, and its authorship lost —
// so the guards false-fire on this session's OWN renamed/staged files.
const GIT_GLOBAL_OPTS_WITH_VALUE = new Set(['-C', '-c'])

/**
 * Advance past `git`'s global options to the index of the subcommand token.
 * Handles value-taking opts (`-C <dir>`, `-c <cfg>`), `--key=value` /
 * `--key value` long forms, and bare flags (`--no-pager`, `-p`). `start` is the
 * index of the `git` token; returns the index of the verb (`add`/`mv`/`rm`/…)
 * or `tokens.length` when none remains.
 */
export function gitVerbIndex(tokens: readonly string[], start: number): number {
  let k = start + 1
  while (k < tokens.length) {
    const tok = tokens[k]!
    if (!tok.startsWith('-')) {
      return k
    }
    // `--git-dir=…` / `-c key=val` carry their value inline — one token.
    if (tok.includes('=')) {
      k += 1
      continue
    }
    // `-C <dir>` / `-c <cfg>` / `--git-dir <dir>` consume the next token.
    if (GIT_GLOBAL_OPTS_WITH_VALUE.has(tok) || tok === '--git-dir') {
      k += 2
      continue
    }
    // Bare flag (`--no-pager`, `-p`): skip just this token.
    k += 1
  }
  return k
}

/**
 * Parse `git add|mv|rm <path>` arguments out of a Bash command line and add the
 * resolved absolute paths to `touched`. Broad forms (`git add .` / `-A`) are
 * NOT surgical adds and are skipped — they don't establish authorship of a
 * specific file. Tolerates leading `NAME=val` env assignments, git global
 * options (`git -C <dir> mv …`), and `&&` / `;` / `|` chains. Paths are
 * resolved against `-C <dir>` when present (so repo-relative args under
 * `git -C <repo>` resolve to the repo, not the hook's cwd).
 */
export function addTouchedFromBash(
  command: string,
  touched: Set<string>,
): void {
  const detailed = touchedFromBashDetailed(command)
  for (const p of detailed.authored) {
    touched.add(p)
  }
  for (const p of detailed.staged) {
    touched.add(p)
  }
}

export interface TouchedFromBash {
  // `git mv` / `git rm` targets — a rename or deletion this session
  // performed IS its work.
  readonly authored: Set<string>
  // `git add` targets — staging is NOT authorship: adding a path a peer
  // session wrote must not make it land under this session's signature.
  readonly staged: Set<string>
}

/**
 * The directory a `-C <dir>` in the global-option run sets as the resolve base,
 * or `''` when the run carries none. `from` is the index of the `git` token;
 * the scan stops at the first non-option token, the subcommand.
 */
function gitOptionBaseDir(tokens: readonly string[], from: number): string {
  for (let g = from + 1; g < tokens.length - 1; g += 1) {
    if (tokens[g] === '-C') {
      return tokens[g + 1]!
    }
    if (!tokens[g]!.startsWith('-')) {
      break
    }
  }
  return ''
}

/**
 * Read one `&&`-free command segment and record its `git add|mv|rm` targets.
 * A segment that is not a git invocation, or whose verb is another one, adds
 * nothing.
 */
function addSegmentGitTargets(
  segment: string,
  authored: Set<string>,
  staged: Set<string>,
): void {
  const tokens = segment.trim().split(/\s+/)
  let j = 0
  while (j < tokens.length && tokens[j]!.includes('=')) {
    j += 1
  }
  if (tokens[j] !== 'git') {
    return
  }
  const base = gitOptionBaseDir(tokens, j)
  const verbIndex = gitVerbIndex(tokens, j)
  const verb = tokens[verbIndex]
  if (verb !== 'add' && verb !== 'mv' && verb !== 'rm') {
    return
  }
  const argList = tokens.slice(verbIndex + 1)
  for (let k = 0, { length: klen } = argList; k < klen; k += 1) {
    const arg = argList[k]!
    if (arg.startsWith('-') || arg === '.') {
      continue
    }
    const abs = base ? path.resolve(base, arg) : path.resolve(arg)
    if (verb === 'add') {
      staged.add(abs)
    } else {
      authored.add(abs)
    }
  }
}

/**
 * The `git add|mv|rm` targets in a Bash command, split by what the verb
 * proves. Same tolerance as addTouchedFromBash for env assignments, git
 * global options, and command chains.
 */
export function touchedFromBashDetailed(command: string): TouchedFromBash {
  const authored = new Set<string>()
  const staged = new Set<string>()
  const segments = command.split(/(?:&&|;|\n|\|\|)/)
  for (let i = 0, { length } = segments; i < length; i += 1) {
    addSegmentGitTargets(segments[i]!, authored, staged)
  }
  return { authored, staged }
}
