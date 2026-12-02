/**
 * @file Files-field coverage — the one matcher for "would npm/pnpm pack this
 *   path?", shared by the pack-contents gate (classifying real tarball
 *   entries) and the publish pack surface. Supports leading `./` and trailing
 *   `/` normalization without stripping leading dots from `.claude-plugin`,
 *   `.mcp.json`, or `.cargo`, globstars (`**`), and `!`-prefixed negations.
 *
 *   Upstream references:
 *   - npm/npm-packlist@v11.3.2: https://github.com/npm/npm-packlist/blob/v11.3.2/lib/index.js
 *   - pnpm/pnpm@v12.28.0: https://github.com/pnpm/pnpm/blob/v12.28.0/pnpm/crates/fs-packlist/src/ignore_walk.rs
 */

import { normalizePath } from '../paths/normalize.mts'

export function normalizeFilesPattern(pattern: string): string {
  return normalizePath(pattern)
    .replace(/^\.\//u, '')
    .replace(/^\/+/u, '')
    .replace(/\/+$/u, '')
}

export function matchFilesPattern(relPath: string, pattern: string): boolean {
  const clean = normalizeFilesPattern(pattern)
  if (clean === '') {
    return false
  }
  if (clean.includes('*')) {
    const re = new RegExp(
      `^${clean
        .replaceAll('.', '\\.')
        .replaceAll('**/', '@@GLOBSTAR_DIR@@')
        .replaceAll('**', '@@DOUBLESTAR@@')
        .replaceAll('*', '[^/]*')
        .replaceAll('@@DOUBLESTAR@@', '.*')
        .replaceAll('@@GLOBSTAR_DIR@@', '(?:.*/)?')}$`,
      'u',
    )
    return re.test(relPath)
  }
  return relPath === clean || relPath.startsWith(`${clean}/`)
}

/**
 * True when a tarball-relative path is covered by a package.json `files`
 * entry, a listed file, or anything under a listed directory, honoring `!`
 * negation entries in order. A missing / empty `files` field covers
 * everything, npm's default. Pure.
 */
export function isCoveredByFiles(
  entry: string,
  filesField: readonly string[] | undefined,
): boolean {
  if (!filesField || filesField.length === 0) {
    return true
  }
  const e = normalizeFilesPattern(entry)
  let covered = false
  for (let i = 0; i < filesField.length; i += 1) {
    const raw = filesField[i]!
    if (raw.startsWith('!')) {
      const negPattern = raw.slice(1)
      if (matchFilesPattern(e, negPattern)) {
        covered = false
      }
    } else if (matchFilesPattern(e, raw)) {
      covered = true
    }
  }
  return covered
}
