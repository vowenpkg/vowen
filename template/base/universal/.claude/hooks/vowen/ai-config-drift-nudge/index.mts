/**
 * @file Claude Code Stop hook — ai-config-drift-nudge.
 *   Fires at turn-end. Runs `git status --porcelain` and flags any
 *   modified / untracked file under an AI-assistant config tree
 *   (`.claude/`, `.cursor/`, `.gemini/`, `.vscode/`).
 *   Threat (2026-06 Miasma-class npm worm): a self-replicating package's
 *   postinstall WRITES payloads into AI-assistant config files — a
 *   persistence + repo-poisoning angle. Claude Code hooks can't intercept
 *   that OS-level write, it isn't a Claude tool call, but the change shows
 *   up as git drift on the next turn. A `.cursor/` or `.gemini/` tree
 *   appearing in a repo that never had one — or `.claude/` files changing
 *   without a corresponding Claude edit — is the postinstall signature.
 *   This reminder surfaces that drift so the agent INSPECTS the files for
 *   poisoning, see ai-config-poisoning-guard for the fingerprint set
 *   before trusting or committing them. It never blocks (Stop hooks fire
 *   after the turn) — it makes the drift visible at the turn that revealed
 *   it. Pairs with ai-config-poisoning-guard, which blocks Claude's own
 *   poison-shaped writes at edit time.
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { isAiConfigSurface } from '../_shared/ai-config-surfaces.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import { resolveProjectPath } from '../_shared/paths.mts'

export function getProjectDir(): string {
  return resolveProjectPath()
}

export function isAiConfigPath(p: string): boolean {
  return isAiConfigSurface(p)
}

interface DriftEntry {
  readonly status: string
  readonly path: string
}

export function parseAiConfigDrift(out: string): DriftEntry[] {
  const entries: DriftEntry[] = []
  const lineList = out.split(/\r?\n/)
  for (let i = 0, { length } = lineList; i < length; i += 1) {
    const line = lineList[i]!
    if (!line) {
      continue
    }
    const status = line.slice(0, 2)
    const rest = line.slice(3)
    const arrow = rest.indexOf(' -> ')
    const filePath = arrow === -1 ? rest : rest.slice(arrow + 4)
    if (isAiConfigPath(filePath)) {
      entries.push({ status, path: filePath })
    }
  }
  return entries
}

export const hook = defineHook({
  check: () => {
    const repoDir = getProjectDir()
    const r = spawnSync('git', ['status', '--porcelain'], {
      cwd: repoDir,
      timeout: spawnTimeoutMs(5000),
    })
    if (r.error || r.status !== 0 || typeof r.stdout !== 'string') {
      return undefined
    }
    const drift = parseAiConfigDrift(r.stdout)
    if (!drift.length) {
      return undefined
    }

    return notify(
      `ai-config-drift-nudge: review ${drift.length} changed config path(s).`,
    )
  },
  event: 'Stop',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
