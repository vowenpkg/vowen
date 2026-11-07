/**
 * @file The agent-READ configuration surfaces a repo-poisoning worm targets.
 *   One list, because two hooks consume it — `ai-config-poisoning-guard` scans
 *   content written to these paths, and `ai-config-drift-nudge` reports when
 *   one changes underfoot. They previously each carried a private copy, so a
 *   harness added to one was invisible to the other.
 */

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

/**
 * Config DIRECTORIES an AI host loads instructions from, matched as a path
 * segment at any depth.
 *
 * Every harness the keel itself generates an adapter for belongs here. A dir
 * the keel writes but does not watch is the worst of both: the repo hands a
 * host a rules file, and nothing notices when that file is rewritten.
 */
export const AI_CONFIG_DIRS: readonly string[] = [
  '.claude',
  '.clinerules',
  '.codex',
  '.cursor',
  '.gemini',
  '.kiro',
  '.opencode',
  '.vscode',
  '.windsurf',
]

/**
 * Config FILES carrying the same authority as a whole config dir.
 *
 * These sit at the repo root with no containing directory to match, so a
 * segment test alone never sees them. `AGENTS.md` is the cross-harness rules
 * projection and `opencode.json` names the MCP servers a session will launch —
 * both are read by a host on startup, and neither is a human deliverable.
 */
export const AI_CONFIG_FILES: readonly string[] = ['AGENTS.md', 'opencode.json']

/**
 * Whether `p` names an agent-read configuration surface.
 *
 * Callers apply their own exemptions BEFORE calling: the poisoning guard
 * exempts `.claude/plans/` and `.claude/reports/`, which are write-only human
 * deliverables rather than instruction config.
 */
export function isAiConfigSurface(p: string): boolean {
  const normalized = normalizePath(p)
  const segments = normalized.split('/')
  for (let i = 0, { length } = segments; i < length; i += 1) {
    if (AI_CONFIG_DIRS.includes(segments[i]!)) {
      return true
    }
  }
  const basename = segments[segments.length - 1] ?? ''
  return AI_CONFIG_FILES.includes(basename)
}
