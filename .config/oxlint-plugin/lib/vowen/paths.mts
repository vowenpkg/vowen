/*
 * @file Shared path-suffix constants for vowen-canonical files that any plugin
 *   rule may need to recognize. Centralizing these out of individual rule files
 *   lets multiple rules share the same opt-in / opt-out list without
 *   duplicating the path string + its rationale comment. Examples of
 *   consumers:
 *
 *   - `no-file-scope-oxlint-disable` exempts `.vowen/scripts/paths.mts`
 *     (deliberate flow-ordered exports, see PATHS_FILE constant below).
 *   - `vowen/prefer-cached-for-loop` and `vowen/no-cached-for-on-iterable`
 *     share `lib/iterable-kind.mts` for the binding-kind heuristic — sibling
 *     pattern. When a new rule needs to recognize one of these path patterns,
 *     add the import here and use the constant, not a re-spelled literal.
 */

/**
 * The vowen's "1 path, 1 reference" source-of-truth file. Each vowen repo has
 * one. Its exports are ordered by path-resolution flow (REPO_ROOT → primary
 * roots → build paths → helpers) — deliberately not alphabetical, and the order
 * is load-bearing for code review. Anything keyed on per-file behavior that
 * recognizes `paths.mts` should match by suffix.
 */
import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

export const PATHS_FILE = '.vowen/scripts/paths.mts'

/**
 * Plugin-internal rule directories. Each rule lives at
 * `.config/oxlint-plugin/{vowen,repo}/<id>/` with its `index.mts` and a
 * co-located `test/` (mirrors `.claude/hooks/`). A rule's own files often
 * contain the banned shape they ban as lookup-table data (e.g.
 * `no-status-emoji` literally contains the emoji it bans) and its tests
 * intentionally exercise that shape — so the whole plugin subtree is
 * self-exempt. Matching the plugin-dir prefix covers every rule's index.mts,
 * its test/, and the shared lib/ + _shared/ helpers.
 */
export const PLUGIN_VOWEN_DIR = '.config/oxlint-plugin/vowen/'
export const PLUGIN_REPO_DIR = '.config/repo/oxlint-plugin/'

/**
 * True when `filename` is inside the plugin's own rule subtree, either tier.
 */
export function isPluginInternalPath(filename: string): boolean {
  const normalized = normalizePath(filename)
  return (
    normalized.includes(PLUGIN_VOWEN_DIR) ||
    normalized.includes(PLUGIN_REPO_DIR)
  )
}

/**
 * True when `filename` points at the vowen-canonical
 * `.vowen/scripts/paths.mts`.
 */
export function isPathsModule(filename: string): boolean {
  return normalizePath(filename).endsWith(PATHS_FILE)
}

/**
 * Context-aware wrapper around `isPluginInternalPath`: true when the file
 * currently being linted is one of the plugin's own rule / test files. Rules
 * call this to exempt their own rule-data + fixtures (where the patterns they
 * detect appear as literal strings, not real violations). Takes the rule
 * `context` so call sites read as `isPluginSelfFile(context)`.
 */
export function isPluginSelfFile(context: {
  filename?: string | undefined
  getFilename?: (() => string) | undefined
}): boolean {
  const filename = context.filename ?? context.getFilename?.() ?? ''
  return isPluginInternalPath(filename)
}
