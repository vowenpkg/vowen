/**
 * Keel roster reader for skill runners.
 *
 * The canonical keel-repo list lives in ONE place — cascading-commits/lib/
 * keel-repos.json — an object with a `repos` array, each entry carrying a
 * `name` plus its publish channels and opt-ins. Four sibling skill libs
 * (tidying-worktrees, tidying-files,
 * tidying-rolldown-bundles, auditing-api-surface) each re-declared their own
 * `KEEL_REPOS_FILE` path + `readRoster()`; cascading-commits builds the path a
 * fifth way. That is five constructions of one path — a "1 path, 1 reference"
 * violation that drifts, one copy's error message, another's filter. This
 * module is the single owner: `KEEL_REPOS_FILE` is built once here, and every
 * consumer imports `readRoster()` instead of re-reading the file.
 *
 * `readRoster()` preserves file order — it never sorts — so whatever grouping
 * the roster file encodes survives the read.
 */

import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

const logger = getDefaultLogger()

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))

/**
 * The canonical keel roster file. Built exactly once, here. From
 * `_shared/scripts/` the roster is two levels up (to the `keel/` skills root)
 * then into `cascading-commits/lib/`.
 */
export const KEEL_REPOS_FILE = path.join(
  SCRIPT_DIR,
  '..',
  '..',
  'cascading-commits',
  'lib',
  'keel-repos.json',
)

/**
 * Read the canonical keel roster, preserving file order. Throws a fix-shaped
 * error when the roster file is absent (the skill tree is incomplete —
 * re-cascade rather than hand-patch).
 */
export function readRoster(): string[] {
  if (!existsSync(KEEL_REPOS_FILE)) {
    throw new Error(
      `keel roster not found at ${KEEL_REPOS_FILE}. The canonical list lives at cascading-commits/lib/vowen-repos.json; re-cascade the skill tree to restore it.`,
    )
  }
  const parsed = JSON.parse(readFileSync(KEEL_REPOS_FILE, 'utf8')) as {
    repos?: ReadonlyArray<{ name?: string | undefined }> | undefined
  }
  const repos = parsed?.repos
  if (!Array.isArray(repos)) {
    throw new Error(
      `keel roster at ${KEEL_REPOS_FILE} has no \`repos\` array. Every entry is an object carrying a \`name\`; re-cascade the skill tree to restore it.`,
    )
  }
  const names: string[] = []
  for (let i = 0, { length } = repos; i < length; i += 1) {
    const name = repos[i]?.name
    if (typeof name === 'string' && name.length > 0) {
      names.push(name)
    }
  }
  return names
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const repo of readRoster()) {
    // logger.log is prefix-free plain stdout — stays one repo per line for
    // shell piping.
    logger.log(repo)
  }
}
