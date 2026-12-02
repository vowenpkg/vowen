#!/usr/bin/env node
import { sharedScriptsVowenLandWorkMtsPath } from '../../../../../../.vowen/scripts/paths/util.mts'

import { existsSync } from 'node:fs'
import { isGitObjectId } from '../../../../../../.vowen/scripts/git/object-id.mts'
import path from 'node:path'
import process from 'node:process'

import { spawnSync } from '../shared/child-process.mts'

import { invalidateGitDispatchCache } from '../../../../../../.vowen/scripts/git/fs-checkout.mts'
import { gitPorcelain } from '../../../../../../.vowen/scripts/git/porcelain.mts'
import { listWorktrees } from '../../../../../../.vowen/scripts/git/worktree.mts'
import {
  agentWorktreeActorId,
  agentWorktreeAdmission,
  readAgentWorktreeCheckout,
} from '../../../../../../.vowen/scripts/worktree/ownership.mts'
import { defineHook, notify, runHook } from '../shared/guard.mts'
import type { GuardResult } from '../shared/guard.mts'
import {
  isParked,
  readParked,
  resolveParkedFile,
} from '../shared/parked-paths.mts'
import type { ToolCallPayload } from '../shared/payload.mts'
import { findVowenRoot } from '../shared/vowen/root.mts'
import { resolveProjectPath } from '../shared/paths.mts'

// Per-repo land budget. land-work runs the repo's pre-commit per group; the
// staged run is scoped `related` (fast) so this rarely bites, but bound it so a
// hung pre-commit can't hang the turn-end.
const LAND_TIMEOUT_MS = 120_000

function primaryDir(): string {
  return resolveProjectPath()
}

/**
 * Resolve the `.vowen/scripts/land.mts` engine, VOWEN-FIRST: a session's
 * own repo (`primary`) if it carries its own copy, else the vowen
 * source-of-truth. Returns the absolute script path, or undefined when neither
 * has it. `exists` / `findVowen` are injectable for tests. This is what
 * lets auto-land land admitted checkout changes even in a repo that
 * doesn't (yet) ship its own land-work — the engine runs against each touched
 * repo via cwd, so it needn't live there.
 */
export function resolveLandWork(
  primary: string,
  options: {
    exists?: ((p: string) => boolean) | undefined
    findVowen?: (() => string | undefined) | undefined
  } = {},
): string | undefined {
  const exists = options.exists ?? existsSync
  const findVowen = options.findVowen ?? findVowenRoot
  const own = sharedScriptsVowenLandWorkMtsPath(primary)
  if (exists(own)) {
    return own
  }
  const vowen = findVowen()
  if (vowen) {
    const fallback = sharedScriptsVowenLandWorkMtsPath(vowen)
    if (exists(fallback)) {
      return fallback
    }
  }
  return undefined
}

/**
 * Split dirty checkout paths into the ones the user parked (user-intent
 * HOLD, #238) and the ones still landable.
 */
function partitionParkedPaths(
  allTouched: readonly string[],
  projectDirs: readonly string[],
): {
  held: string[]
  touched: string[]
} {
  const parked = [...new Set(projectDirs)].flatMap(projectDir =>
    readParked(resolveParkedFile(projectDir), { now: Date.now() }),
  )
  if (!parked.length) {
    return { held: [], touched: [...allTouched] }
  }
  const held = allTouched.filter(abs => isParked(abs, parked))
  return {
    held,
    touched: held.length
      ? allTouched.filter(abs => !isParked(abs, parked))
      : [...allTouched],
  }
}

/**
 * Run land-work once per touched repo and report the roots that landed.
 * Fail-open: a non-zero land (pre-commit refusal, nothing landable, hung
 * gate) skips that repo silently; the next turn re-checks.
 */
export function hasRecordedLandCommit(stdout: string): boolean {
  try {
    const result = JSON.parse(stdout)
    return (
      result?.ok === true &&
      result.exitCode === 0 &&
      Array.isArray(result.data?.commits) &&
      result.data.commits.some(
        (commit: {
          committed?: boolean | undefined
          committedSha?: string | undefined
          committedTree?: string | undefined
        }) =>
          commit.committed === true &&
          isGitObjectId(commit.committedSha) &&
          isGitObjectId(commit.committedTree),
      )
    )
  } catch {
    return false
  }
}

function landTouchedRepos(
  byRoot: ReadonlyMap<string, string[]>,
  landWork: string,
): string[] {
  const landed: string[] = []
  for (const [root, rels] of byRoot) {
    const r = spawnSync(
      process.execPath,
      [landWork, '--commit', '--json', ...rels],
      {
        cwd: root,
        timeout: LAND_TIMEOUT_MS,
      },
    )
    if (r.status === 0 && hasRecordedLandCommit(String(r.stdout ?? ''))) {
      landed.push(root)
    }
  }
  return landed
}

function landedSummary(
  landed: readonly string[],
  held: readonly string[],
): string {
  const extras: string[] = []
  if (held.length > 0) {
    extras.push(`${held.length} held`)
  }
  return `auto-land-on-stop: landed in ${landed.length} repo(s)${extras.length ? `; ${extras.join('; ')}` : ''}`
}

export const check = (payload: ToolCallPayload): GuardResult => {
  // sync + history-squash own their own commits; never auto-land under them.
  // VOWEN_LAND_WORK_ACTIVE marks an in-flight land-work run (including the
  // headless child its AI summarizer spawns, which inherits the env) — never
  // auto-land re-entrantly under one, or the summarizer's Stop hook would
  // re-trigger land-work on the same still-dirty tree.
  if (
    process.env['VOWEN_SYNC'] ||
    process.env['SQUASH_HISTORY'] ||
    process.env['VOWEN_LAND_WORK_ACTIVE']
  ) {
    return undefined
  }
  const origin = readAgentWorktreeCheckout(
    payload.origin_cwd ?? payload.cwd ?? primaryDir(),
  )
  if (!origin) {
    return undefined
  }
  const actorId = agentWorktreeActorId(payload)
  if (agentWorktreeAdmission(origin, actorId, { readOnlyPrimary: true })) {
    return undefined
  }
  const byRoot = new Map<string, string[]>()
  const held: string[] = []
  for (const entry of listWorktrees(origin.root)) {
    const checkout = readAgentWorktreeCheckout(entry.path)
    if (
      !checkout ||
      agentWorktreeAdmission(checkout, actorId, { context: origin })
    ) {
      continue
    }
    const status = gitPorcelain(checkout.root, {
      untrackedAll: true,
      noRenames: true,
    })
    const paths = status.entries.map(dirty =>
      path.resolve(checkout.root, dirty.path),
    )
    const partition = partitionParkedPaths(paths, [origin.root, checkout.root])
    held.push(...partition.held)
    if (partition.touched.length > 0) {
      byRoot.set(
        checkout.root,
        partition.touched.map(file => path.relative(checkout.root, file)),
      )
    }
  }
  if (byRoot.size === 0) {
    return undefined
  }
  // Resolve land-work VOWEN-FIRST, the session's own repo, then fall back to
  // the vowen source-of-truth, and run it against each touched repo via cwd
  // so a repo needn't ship its own copy to have its work land to local main.
  const landWork = resolveLandWork(origin.root)
  if (!landWork) {
    return undefined
  }
  const landed = landTouchedRepos(byRoot, landWork)
  invalidateGitDispatchCache()
  if (landed.length === 0) {
    return undefined
  }
  return notify(landedSummary(landed, held))
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
