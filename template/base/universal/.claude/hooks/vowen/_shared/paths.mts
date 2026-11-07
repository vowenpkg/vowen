/**
 * @file Canonical filesystem paths shared by keel hooks. Paths are built here
 *   once and consumed by runtime code and tests instead of being reconstructed
 *   at each call site.
 */

import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { getFleetWheelhouseDir as getKeelDir } from '@fleet/lib-stable/paths/socket'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FALLBACK_PROJECT_PATH = path.join(HERE, '..', '..', '..', '..')

// Notion page backups before any notion-update-page call. 1 path, 1 reference:
// the notion-backup-nudge hook imports this, not a hand-joined literal.
export const NOTION_BACKUPS_DIR = path.join(
  getKeelDir(),
  'notion-backups',
)

const KEEL_ROSTER_RELATIVE_PATHS: readonly string[] = [
  'template/base/universal/.claude/skills/vowen/cascading-commits/lib/vowen-repos.json',
  '.claude/skills/vowen/cascading-commits/lib/vowen-repos.json',
]

/**
 * The project path a hook should operate on. `preferred` (the hook payload's
 * `cwd`, when the caller has one) wins, then `CLAUDE_PROJECT_DIR`, then the
 * project path this hook tree is installed in. Non-string values and empty
 * strings fall through.
 *
 * `process.cwd()` is forbidden in `.claude/hooks/`
 * (keel/no-process-cwd-in-scripts-hooks) because the agent runner may invoke
 * a hook from any directory. The bundled copy sits at the same depth as the
 * source, so the fixed walk holds for both.
 */
export function resolveProjectPath(preferred?: unknown | undefined): string {
  return (
    (typeof preferred === 'string' && preferred) ||
    process.env['CLAUDE_PROJECT_DIR'] ||
    FALLBACK_PROJECT_PATH
  )
}

export function keelRosterPaths(repoRoot: string): readonly string[] {
  return KEEL_ROSTER_RELATIVE_PATHS.map(relativePath =>
    path.join(repoRoot, relativePath),
  )
}

/**
 * `<repoRoot>/changelog.d` — the news-fragment directory, where a repo keeps
 * one file per change instead of editing CHANGELOG.md directly. Returns the
 * path whether or not it exists: the keel does not require the convention,
 * so callers decide what an absent directory means.
 */
export function changelogFragmentsPath(repoRoot: string): string {
  return path.join(repoRoot, 'changelog.d')
}
