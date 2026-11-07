#!/usr/bin/env node
import { sharedScriptsKeelLandWorkMtsPath } from '../../../../scripts/vowen/paths/util.mts'
/*
 * @file Claude Code PostToolUse hook — auto-land-on-edit.
 *
 *   Land session-authored work to LOCAL main after every Edit/Write, instead
 *   of waiting for turn-end. Same engine as auto-land-on-stop
 *   (`scripts/vowen/land.mts`), a tighter cadence: that hook runs once
 *   per turn, so a turn that edits forty files holds forty files of exposure
 *   until it ends.
 *
 *   Why the cadence matters, measured: a session lost roughly fifteen commits
 *   when its checkout was destroyed and re-cloned. `git reflog` held one entry,
 *   `clone`. A local commit does NOT survive that — only a push does — so this
 *   hook shortens the uncommitted window and auto-push-on-stop owns the rest.
 *
 *   Cheap by construction. It exits before spawning anything unless the tool
 *   call actually wrote a file, so a read-only turn costs one payload read.
 *
 *   Verdict: always undefined. This hook ACTS; it never blocks a tool call.
 *   A landing failure is the Stop-time lander's problem to report, because
 *   failing an Edit over a git error would strand the very work it protects.
 */

import process from 'node:process'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'

// The tools that write a file. Anything else leaves nothing to land.
const WRITING_TOOLS: ReadonlySet<string> = new Set([
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Write',
])

// A per-edit landing must stay well under a tool call's latency budget, so it
// is capped far tighter than the Stop-time lander's.
const LAND_BUDGET_MS = 20_000

/**
 * True when this tool call wrote a file, so there is something to land.
 */
export function toolWritesAFile(toolName: string | undefined): boolean {
  return toolName !== undefined && WRITING_TOOLS.has(toolName)
}

/**
 * True when another keel runner owns the commits for this process.
 *
 * A cascade, a history squash, and land-work's own summarizer child all commit
 * on their own terms. Landing under one would race its index or re-enter the
 * lander on a tree it is still rewriting.
 */
export function anotherRunnerOwnsCommits(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env['KEEL_SYNC'] ||
    env['SQUASH_HISTORY'] ||
    env['KEEL_LAND_WORK_ACTIVE'],
  )
}

/**
 * Run the shared landing engine against `repoDir`.
 *
 * Exported so a test drives the decision without spawning git. `--commit`
 * lands to local main only; the push stays with auto-push-on-stop, matching
 * the keel's "land means a local commit" vocabulary.
 */
export function landNow(repoDir: string, landWork: string): void {
  spawnSync(process.execPath, [landWork, '--commit'], {
    cwd: repoDir,
    env: { ...process.env, KEEL_LAND_WORK_ACTIVE: '1' },
    timeout: spawnTimeoutMs(LAND_BUDGET_MS),
  })
}

export const check = (payload: ToolCallPayload): GuardResult => {
  if (!toolWritesAFile(payload.tool_name) || anotherRunnerOwnsCommits()) {
    return undefined
  }
  const repoDir = resolveProjectPath()
  if (!repoDir) {
    return undefined
  }
  const landWork = sharedScriptsKeelLandWorkMtsPath(repoDir)
  landNow(repoDir, landWork)
  return undefined
}

export const hook = defineHook({
  check,
  event: 'PostToolUse',
  type: 'guard',
})

void runHook(hook, import.meta.url)
