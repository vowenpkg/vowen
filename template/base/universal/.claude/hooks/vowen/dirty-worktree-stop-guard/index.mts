#!/usr/bin/env node
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { isKeelPackPayloadPath } from '../_shared/vowen-pack-payload.mts'
import { block, defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import { isGenerated, isUnmerged } from '../_shared/landable.mts'
import {
  isParked,
  readParked,
  resolveParkedFile,
} from '../_shared/parked-paths.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { UNTRACKED_BY_DEFAULT_PREFIXES } from '../_shared/peer-paths.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'

const BYPASS_PHRASE = 'Allow dirty-worktree bypass'
const BLOCK_PATHS_SHOWN = 4

export interface DirtyEntry {
  readonly status: string
  readonly path: string
}

export function isUntrackedByDefault(filePath: string): boolean {
  const normalized = normalizePath(filePath)
  return (
    UNTRACKED_BY_DEFAULT_PREFIXES.some(prefix =>
      normalized.startsWith(prefix),
    ) ||
    // A full path segment ends in -bundled or -vendored.
    /(?:^|\/)[^/]+-(?:bundled|vendored)(?:\/|$)/.test(normalized)
  )
}

export function parsePorcelain(out: string): DirtyEntry[] {
  const entries: DirtyEntry[] = []
  const lines = out.split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (!line) {
      continue
    }
    const status = line.slice(0, 2)
    const rest = line.slice(3)
    const arrow = rest.indexOf(' -> ')
    const filePath = arrow === -1 ? rest : rest.slice(arrow + 4)
    if (
      isUntrackedByDefault(filePath) ||
      isKeelPackPayloadPath(filePath) ||
      isGenerated(filePath) ||
      isUnmerged(status)
    ) {
      continue
    }
    entries.push({ status, path: filePath })
  }
  return entries
}

export function listDirtyEntries(repoDir: string): DirtyEntry[] {
  const result = spawnSync('git', ['status', '--porcelain'], {
    cwd: repoDir,
    timeout: spawnTimeoutMs(5000),
  })
  return result.status === 0 ? parsePorcelain(String(result.stdout)) : []
}

export function formatBlock(dirty: readonly DirtyEntry[]): string {
  const shown = dirty.slice(0, BLOCK_PATHS_SHOWN).map(entry => entry.path)
  const extra = dirty.length - shown.length
  const paths = extra > 0 ? `${shown.join(', ')} +${extra}` : shown.join(', ')
  return [
    'dirty-worktree-stop-guard: the current checkout has uncommitted work.',
    `saw: ${paths}`,
    `fix: finish a verified commit; the user can type "${BYPASS_PHRASE}" to hold the work.`,
  ].join('\n')
}

export interface StopInputs {
  readonly dirtyCount: number
  readonly bypassPresent: boolean
  readonly stopHookActive: boolean
}

export type StopAction = 'allow' | 'note-active' | 'note-bypass' | 'block'

export function decideStopAction(inputs: StopInputs): StopAction {
  if (inputs.dirtyCount === 0) {
    return 'allow'
  }
  if (inputs.bypassPresent) {
    return 'note-bypass'
  }
  if (inputs.stopHookActive) {
    return 'note-active'
  }
  return 'block'
}

export const check = (payload: ToolCallPayload): GuardResult => {
  const repoDir = resolveProjectPath(payload.cwd)
  const parkedEntries = readParked(resolveParkedFile(repoDir), {
    now: Date.now(),
  })
  let heldCount = 0
  const dirty = listDirtyEntries(repoDir).filter(entry => {
    if (isParked(path.resolve(repoDir, entry.path), parkedEntries)) {
      heldCount += 1
      return false
    }
    return true
  })
  const action = decideStopAction({
    dirtyCount: dirty.length,
    bypassPresent: bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE, {
      optionalSuffix: true,
    }),
    stopHookActive:
      (payload as { stop_hook_active?: unknown | undefined })
        .stop_hook_active === true,
  })
  switch (action) {
    case 'allow':
      return heldCount > 0
        ? notify(
            'dirty-worktree-stop-guard: every dirty path is parked by user hold - not blocking.',
          )
        : undefined
    case 'note-bypass':
      return notify(
        'dirty-worktree-stop-guard: dirty-worktree bypass phrase present - not blocking this turn.',
      )
    case 'note-active':
      return notify(
        'dirty-worktree-stop-guard: stop_hook_active - not blocking again this turn.',
      )
    default:
      return block(formatBlock(dirty))
  }
}

export const hook = defineHook({
  bypass: ['dirty-worktree'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'Stop',
  type: 'guard',
})
void runHook(hook, import.meta.url)
