#!/usr/bin/env node
/*
 * @file Prune GitHub Actions workflow runs by the keel retention policy:
 *
 *   - PURGED workflow — path or display name matches a purge pattern
 *     (built-in: `dynamic/dependabot/`, `gh-audit-*`; extend with `--purge`):
 *     every run is deleted, even when the source is on the default branch.
 *   - Workflow whose source is ABSENT from the default branch (deleted file,
 *     an org-managed dynamic workflow, or an orphaned run group): every run
 *     is deleted.
 *   - Workflow whose source EXISTS on the default branch: keep the newest
 *     `--keep N` runs (default 20); with `--days N`, also delete runs older
 *     than the window. When both flags are given the deletions union.
 *
 *   Targets the current clone by default, any repo via `--repo owner/name`,
 *   or every keel roster member via `--all` (needs the cascaded
 *   keel-repos.json). Each repo loops list-then-delete rounds until a round
 *   finds nothing to prune, so API-capped run listings still converge.
 *
 *   Deletes are paced + exponentially backed off: GitHub's SECONDARY rate
 *   limit 403-throttles rapid run-deletes, separate from the primary quota,
 *   so a tight loop stalls.
 *
 *   Usage: node scripts/vowen/workflow/runs/prune.mts
 *     [--all | --repo owner/name] [--keep N] [--days N] [--purge <glob>]
 *     [--dry-run]
 *   Auth: `gh` (GITHUB_TOKEN in CI, keychain locally); needs `actions: write`.
 */

import { getScriptArgs } from '../../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import { parseArgs } from 'node:util'
import { joinAnd } from '@fleet/lib-stable/arrays/join'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getScriptLogger } from '../../process/script-output.mts'

import { sleep } from '@fleet/lib-stable/promises/timers'

import {
  keelReposPath,
  parseKeelRepos,
} from '../../check/member-ci-fires-on-push.mts'
import { REPO_ROOT } from '../../paths.mts'
import { runCapture } from '../../registry/shared.mts'
import { createBackoff } from '../../process/backoff.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

const logger = getScriptLogger()

// Repos pruned concurrently in `--all` mode — modest, so the shared token's
// secondary rate limit backs off instead of stalling every worker at once.
const CONCURRENCY = 3
const INITIAL_BACKOFF_MS = 15_000
const KEEP_DEFAULT = 20
const MAX_BACKOFF_MS = 300_000
// Safety bound on prune rounds per repo; a repo still finding doomed runs at
// the bound is reported loud, never silently left partial.
const MAX_PASSES = 50
const MS_PER_DAY = 86_400_000
const PACE_MS = 1500
// Run groups purged wholesale regardless of source presence: the Dependabot
// dynamic workflows (update-graph / dependabot-updates) and the retired
// gh-audit-* audit workflows.
const PURGE_PATTERNS_DEFAULT = ['dynamic/dependabot/', 'gh-audit-*']
// Retry refused deletions with a bounded exponential delay.
const REFUSED_RETRIES = 3
const REFUSED_RETRY_DELAY_MS = 180_000
const RETENTION_DAYS_DEFAULT = 15

export interface WorkflowEntry {
  id: number
  name: string
  path: string
}

export interface RunEntry {
  createdAt: number
  id: number
  workflowId: number
}

export type SourcePresence = 'absent' | 'error' | 'present'

// The opt-in marker a workflow carries to ask for TIGHTER retention than the
// keel default. A `# prune: keep=N` comment overrides the keep-count for that
// workflow's runs only — the release reconcile poll chain uses
// `# prune: keep=2` so its streak of no-op polls is reaped down to the newest
// couple on every sweep instead of accumulating 20. Only a keep SMALLER than
// the policy wins; a larger marker is ignored, so the opt-in can never widen
// retention past the keel ceiling.
//
// Why a regex and not the YAML parser: the marker is a COMMENT, and YAML
// parsers strip comments — `parseDocument` drops `# prune: keep=N` before any
// key walk could see it. The marker is anchored to start-of-line (after
// optional indent), which is where a directive lives and where a block-scalar
// string continuation essentially never reproduces `# prune:` at column 0.
const PRUNE_KEEP_MARKER = /^[ \t]*#\s*prune:\s*keep=(\d+)[ \t]*$/im

/**
 * The keep-count a workflow's source opts into, or undefined when it carries
 * no marker (or an unreadable one). Pure: source text in, number out, so the
 * spec pins the marker dialect without a network.
 */
export function parsePruneKeepMarker(source: string): number | undefined {
  const match = PRUNE_KEEP_MARKER.exec(source)
  if (!match) {
    return undefined
  }
  const keep = Number(match[1])
  return Number.isInteger(keep) && keep >= 0 ? keep : undefined
}

export type WorkflowStatus = 'absent' | 'present' | 'purged'

export interface RetentionPolicy {
  cutoff: number | undefined
  keep: number | undefined
}

export interface PruneRepoConfig {
  dryRun: boolean
  policy: RetentionPolicy
  purgeMatch: (workflow: WorkflowEntry) => boolean
}

export interface PruneRepoResult {
  deleted: number
  failed: number
  ok: boolean
  planned: number
}

// Compile a case-insensitive matcher from a `*`-wildcard pattern. The match
// is unanchored, so a plain substring works without wildcards.
export function globToRegExp(glob: string): RegExp {
  const source = glob
    .split('*')
    .map(part => part.replace(/[$()+.?[\\\]^{|}]/g, String.raw`\$&`))
    .join('.*')
  return new RegExp(source, 'i')
}

// True when the workflow's path or display name matches any purge pattern.
export function buildPurgeMatcher(
  patterns: readonly string[],
): (workflow: WorkflowEntry) => boolean {
  const regexps = patterns.map(globToRegExp)
  return workflow =>
    regexps.some(re => re.test(workflow.path) || re.test(workflow.name))
}

// Resolve the effective retention window in days from the raw `--days` CLI
// value: a finite positive number wins, anything else (absent/NaN/<=0) falls
// back to the default.
export function resolveRetentionDays(rawDays: string | undefined): number {
  const days = Number(rawDays ?? RETENTION_DAYS_DEFAULT)
  return Number.isFinite(days) && days > 0 ? days : RETENTION_DAYS_DEFAULT
}

// Parse the raw `--keep` CLI value: a non-negative integer wins, anything
// else is invalid and returns undefined so the caller can fail loud.
export function resolveKeepCount(rawKeep: string): number | undefined {
  const keep = Number(rawKeep)
  return Number.isInteger(keep) && keep >= 0 ? keep : undefined
}

export function computeCutoff(retentionDays: number, now: number): number {
  return now - retentionDays * MS_PER_DAY
}

/**
 * The keep-count that actually applies to one workflow. The `# prune: keep=N`
 * opt-in only ever TIGHTENS: when both a marker and a keel keep exist the
 * smaller wins, so a workflow can never widen its retention past the ceiling.
 * Whichever one exists alone applies as-is.
 */
export function resolveEffectiveKeep(
  marker: number | undefined,
  policyKeep: number | undefined,
): number | undefined {
  if (policyKeep !== undefined && marker !== undefined) {
    return Math.min(marker, policyKeep)
  }
  return marker ?? policyKeep
}

export interface GroupRetentionConfig {
  readonly cutoff: number | undefined
  readonly keep: number | undefined
}

/**
 * The doomed run ids inside ONE present workflow's run group, which the caller
 * has already sorted newest-first. A run dies when it sits beyond the keep
 * count, or when it predates the cutoff. Pure, and it preserves the group's
 * order so the caller's overall delete order stays deterministic.
 */
export function selectDoomedRunIds(
  group: readonly RunEntry[],
  config: GroupRetentionConfig,
): number[] {
  const { cutoff, keep } = config
  const doomed: number[] = []
  for (let i = 0, { length } = group; i < length; i += 1) {
    const run = group[i]!
    const beyondCount = keep !== undefined && i >= keep
    const expired = cutoff !== undefined && run.createdAt < cutoff
    if (beyondCount || expired) {
      doomed.push(run.id)
    }
  }
  return doomed
}

// The retention decision, pure — no gh/network access. Purged and absent
// workflows, and orphaned run groups missing from the status map, lose every
// run; a present workflow keeps its newest `policy.keep` runs, minus any
// that predate `policy.cutoff`. A workflow that opts into tighter retention
// (the `# prune: keep=N` marker) keeps `min(marker, policy.keep)` instead.
export function selectRunsToDelete(
  runs: readonly RunEntry[],
  statusById: ReadonlyMap<number, WorkflowStatus>,
  policy: RetentionPolicy,
  options?: { keepById?: ReadonlyMap<number, number> | undefined } | undefined,
): number[] {
  const opts = { __proto__: null, ...options } as {
    keepById?: ReadonlyMap<number, number> | undefined
  }
  const keepById = opts.keepById
  const groups = new Map<number, RunEntry[]>()
  for (let i = 0, { length } = runs; i < length; i += 1) {
    const run = runs[i]!
    const group = groups.get(run.workflowId)
    if (group) {
      group.push(run)
    } else {
      groups.set(run.workflowId, [run])
    }
  }
  const doomed: number[] = []
  for (const { 0: workflowId, 1: group } of groups) {
    const status = statusById.get(workflowId) ?? 'absent'
    if (status !== 'present') {
      for (let i = 0, { length } = group; i < length; i += 1) {
        doomed.push(group[i]!.id)
      }
      continue
    }
    const keep = resolveEffectiveKeep(keepById?.get(workflowId), policy.keep)
    group.sort((a, b) => b.createdAt - a.createdAt)
    const groupDoomed = selectDoomedRunIds(group, {
      cutoff: policy.cutoff,
      keep,
    })
    for (let i = 0, { length } = groupDoomed; i < length; i += 1) {
      doomed.push(groupDoomed[i]!)
    }
  }
  return doomed
}

export async function resolveRepoSlug(): Promise<string | undefined> {
  const fromEnv = getEnvValue('GITHUB_REPOSITORY')
  if (fromEnv) {
    return fromEnv
  }
  const r = await runCapture('git', ['remote', 'get-url', 'origin'], REPO_ROOT)
  if (r.code !== 0) {
    return undefined
  }
  // Capture "owner/repo" from an https or ssh GitHub remote URL, dropping an
  // optional `.git` suffix and any trailing whitespace.
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\s*$/.exec(r.stdout)
  return match?.[1]
}

// Resolve the default branch, or undefined when the repo read fails — the
// caller must abort rather than guess: a wrong branch makes every workflow
// look absent, which would doom every run.
export async function resolveDefaultBranch(
  repo: string,
): Promise<string | undefined> {
  const r = await runCapture(
    'gh',
    ['api', `/repos/${repo}`, '--jq', '.default_branch'],
    REPO_ROOT,
  )
  const branch = r.stdout.trim()
  return r.code === 0 && branch ? branch : undefined
}

// The decoded body of a workflow source file on the branch, or undefined on
// any failure — a missing marker is a normal case, so an unreadable body is
// not an error here the way it is for presence: the workflow just gets no
// opt-in and falls back to the keel keep.
export async function readWorkflowSource(
  repo: string,
  filePath: string,
  branch: string,
): Promise<string | undefined> {
  const r = await runCapture(
    'gh',
    [
      'api',
      `/repos/${repo}/contents/${filePath}?ref=${branch}`,
      '--jq',
      '.content',
    ],
    REPO_ROOT,
  )
  if (r.code !== 0 || !r.stdout.trim()) {
    return undefined
  }
  try {
    return Buffer.from(r.stdout.trim(), 'base64').toString('utf8')
  } catch {
    return undefined
  }
}

// Whether the workflow source file exists on the branch. Only an explicit
// HTTP 404 body counts as absent; any other failure, rate limit, network
// reports 'error' so the caller aborts instead of dooming live runs.
export async function sourceExistsOnBranch(
  repo: string,
  filePath: string,
  branch: string,
): Promise<SourcePresence> {
  const r = await runCapture(
    'gh',
    [
      'api',
      `/repos/${repo}/contents/${filePath}?ref=${branch}`,
      '--jq',
      '.sha',
    ],
    REPO_ROOT,
  )
  if (r.code === 0 && !!r.stdout.trim()) {
    return 'present'
  }
  return /"status"\s*:\s*"404"/.test(r.stdout) ? 'absent' : 'error'
}

export async function listWorkflows(
  repo: string,
): Promise<WorkflowEntry[] | undefined> {
  const r = await runCapture(
    'gh',
    [
      'api',
      '--paginate',
      `/repos/${repo}/actions/workflows`,
      '--jq',
      '.workflows[] | "\\(.id)\\t\\(.path)\\t\\(.name)"',
    ],
    REPO_ROOT,
  )
  if (r.code !== 0) {
    return undefined
  }
  const out: WorkflowEntry[] = []
  const lines = r.stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!.trim()
    if (!line) {
      continue
    }
    const { 0: idRaw, 1: path, 2: name } = line.split('\t')
    const id = Number(idRaw)
    if (Number.isFinite(id) && path) {
      out.push({ id, name: name ?? '', path })
    }
  }
  return out
}

export async function listAllRuns(
  repo: string,
): Promise<RunEntry[] | undefined> {
  const r = await runCapture(
    'gh',
    [
      'api',
      '--paginate',
      `/repos/${repo}/actions/runs?per_page=100&status=completed`,
      '--jq',
      '.workflow_runs[] | "\\(.id)\\t\\(.workflow_id)\\t\\(.created_at)\\t\\(.status)"',
    ],
    REPO_ROOT,
  )
  if (r.code !== 0) {
    return undefined
  }
  const out: RunEntry[] = []
  const lines = r.stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!.trim()
    if (!line) {
      continue
    }
    const { 0: idRaw, 1: wfRaw, 2: createdRaw, 3: status } = line.split('\t')
    if (status !== 'completed') {
      continue
    }
    const id = Number(idRaw)
    const workflowId = Number(wfRaw)
    const createdAt = Date.parse(createdRaw ?? '')
    if (Number.isFinite(id) && Number.isFinite(workflowId)) {
      out.push({
        createdAt: Number.isFinite(createdAt) ? createdAt : 0,
        id,
        workflowId,
      })
    }
  }
  return out
}

export async function deleteRun(
  repo: string,
  runId: number,
): Promise<'deleted' | 'throttled' | 'failed'> {
  const r = await runCapture(
    'gh',
    ['api', '-X', 'DELETE', `/repos/${repo}/actions/runs/${runId}`],
    REPO_ROOT,
  )
  if (r.code === 0) {
    return 'deleted'
  }
  return /rate limit|secondary|abuse|retry/i.test(r.stdout)
    ? 'throttled'
    : 'failed'
}

export interface WorkflowClassificationConfig {
  readonly branch: string
  readonly presenceByPath: Map<string, SourcePresence>
  readonly purgeMatch: (workflow: WorkflowEntry) => boolean
  readonly repo: string
  readonly workflows: readonly WorkflowEntry[]
}

/**
 * Classify every workflow for one round as purged, present, or absent, reusing
 * the sweep-wide presence memo so each path is verified at most once. Returns
 * undefined when a presence probe fails outright: the caller treats that as a
 * repo-level failure rather than guessing a status and deleting on the guess.
 */
export async function classifyWorkflowStatuses(
  config: WorkflowClassificationConfig,
): Promise<Map<number, WorkflowStatus> | undefined> {
  const { branch, presenceByPath, purgeMatch, repo, workflows } = config
  const statusById = new Map<number, WorkflowStatus>()
  for (let i = 0, { length } = workflows; i < length; i += 1) {
    const workflow = workflows[i]!
    if (purgeMatch(workflow)) {
      statusById.set(workflow.id, 'purged')
      continue
    }
    if (isManagedWorkflowPath(workflow.path)) {
      statusById.set(workflow.id, 'present')
      continue
    }
    let presence = presenceByPath.get(workflow.path)
    if (presence === undefined) {
      presence = await sourceExistsOnBranch(repo, workflow.path, branch)
      presenceByPath.set(workflow.path, presence)
    }
    if (presence === 'error') {
      logger.fail(
        `[${repo}] Could not verify ${workflow.path} on ${branch} (non-404 gh api failure). Wanted present-or-404; check rate limit/auth, then re-run.`,
      )
      return undefined
    }
    statusById.set(workflow.id, presence)
  }
  return statusById
}

export interface WorkflowKeepConfig {
  readonly branch: string
  readonly keepByPath: Map<string, number | undefined>
  readonly repo: string
  readonly statusById: ReadonlyMap<number, WorkflowStatus>
  readonly workflows: readonly WorkflowEntry[]
}

/**
 * Collect the per-workflow `# prune: keep=N` opt-in, memoized by path so a
 * path's source is read at most once per sweep. Only PRESENT workflows carry a
 * meaningful override — absent and purged ones lose every run anyway. A
 * workflow with no marker (or an unreadable body) gets no entry and keeps the
 * keel policy.
 */
export async function collectWorkflowKeepCounts(
  config: WorkflowKeepConfig,
): Promise<Map<number, number>> {
  const { branch, keepByPath, repo, statusById, workflows } = config
  const keepById = new Map<number, number>()
  for (let i = 0, { length } = workflows; i < length; i += 1) {
    const workflow = workflows[i]!
    if (
      statusById.get(workflow.id) !== 'present' ||
      isManagedWorkflowPath(workflow.path)
    ) {
      continue
    }
    let keep = keepByPath.get(workflow.path)
    if (keep === undefined && !keepByPath.has(workflow.path)) {
      const source = await readWorkflowSource(repo, workflow.path, branch)
      keep = source === undefined ? undefined : parsePruneKeepMarker(source)
      keepByPath.set(workflow.path, keep)
    }
    if (keep !== undefined) {
      keepById.set(workflow.id, keep)
    }
  }
  return keepById
}

function isManagedWorkflowPath(filepath: string): boolean {
  return normalizePath(filepath).startsWith('dynamic/')
}

export interface DoomedRunSweepConfig {
  readonly doomed: readonly number[]
  readonly repo: string
}

export interface DoomedRunSweepResult {
  readonly deleted: number
  readonly refused: number
}

/**
 * Delete one round's doomed runs, paced, backing off whenever the API throttles
 * and retrying that same run. Returns the round's deleted and refused counts;
 * a refused run is re-listed and retried by the caller's next round.
 */
export async function sweepDoomedRuns(
  config: DoomedRunSweepConfig,
): Promise<DoomedRunSweepResult> {
  const { doomed, repo } = config
  let deleted = 0
  let refused = 0
  const throttle = createBackoff(INITIAL_BACKOFF_MS, {
    maxMs: MAX_BACKOFF_MS,
  })
  for (let i = 0, { length } = doomed; i < length; i += 1) {
    const outcome = await deleteRun(repo, doomed[i]!)
    if (outcome === 'deleted') {
      deleted += 1
      throttle.reset()
      if (deleted % 25 === 0) {
        logger.log(`[${repo}]   deleted ${deleted}/${doomed.length}`)
      }
      await sleep(PACE_MS)
    } else if (outcome === 'throttled') {
      logger.warn(
        `[${repo}]   throttled at ${deleted}; backing off ${Math.round(throttle.currentMs() / 1000)}s`,
      )
      await throttle.wait()
      i -= 1
    } else {
      refused += 1
    }
  }
  return { deleted, refused }
}

// Log the first round's workflow inventory, one line per workflow with the
// status the sweep classified it as.
export function reportWorkflowInventory(
  repo: string,
  workflows: readonly WorkflowEntry[],
  statusById: ReadonlyMap<number, WorkflowStatus>,
): void {
  for (let i = 0, { length } = workflows; i < length; i += 1) {
    const workflow = workflows[i]!
    logger.log(`[${repo}]   ${workflow.path}: ${statusById.get(workflow.id)}`)
  }
}

export interface RefusedGraceConfig {
  readonly deleted: number
  readonly dryRounds: number
  readonly grace: ReturnType<typeof createBackoff>
  readonly refused: number
  readonly repo: string
}

/**
 * Settle the round's refused deletions and return the incremented dry-round
 * count. The delay doubles each consecutive
 * dry round. Returns undefined once REFUSED_RETRIES dry rounds have passed,
 * which tells the caller to give up and let the weekly cadence sweep them. Any
 * round that deleted something resets the streak back to 0.
 */
export async function awaitRefusedGrace(
  config: RefusedGraceConfig,
): Promise<number | undefined> {
  const { deleted, dryRounds, grace, refused, repo } = config
  if (deleted > 0 || refused === 0) {
    grace.reset()
    return 0
  }
  const nextDryRounds = dryRounds + 1
  if (nextDryRounds >= REFUSED_RETRIES) {
    logger.warn(
      `[${repo}]   ${refused} run(s) still refused after ${REFUSED_RETRIES} retry rounds; check Actions permissions before retrying the sweep.`,
    )
    return undefined
  }
  logger.log(
    `[${repo}]   ${refused} run(s) refused deletion; retrying in ${Math.round(grace.currentMs() / 60_000)}m (${nextDryRounds}/${REFUSED_RETRIES})`,
  )
  await grace.wait()
  return nextDryRounds
}

// Prune one repo: classify each workflow (purged / present / absent), select
// doomed runs, remove them paced, and repeat until a round finds nothing —
// the API caps run listings, so one round may not see the whole backlog.
export async function pruneRepo(
  repo: string,
  config: PruneRepoConfig,
): Promise<PruneRepoResult> {
  const cfg = { __proto__: null, ...config } as PruneRepoConfig
  const result: PruneRepoResult = {
    deleted: 0,
    failed: 0,
    ok: true,
    planned: 0,
  }
  const branch = await resolveDefaultBranch(repo)
  if (!branch) {
    logger.fail(
      `[${repo}] Could not read the repo (gh api /repos/${repo} failed). Wanted its default branch; check access/auth, then re-run.`,
    )
    result.ok = false
    return result
  }
  // Source-presence memo, shared across rounds — the workflow inventory
  // barely changes between rounds, so each path is verified once.
  const presenceByPath = new Map<string, SourcePresence>()
  // The keep opt-in memo, same lifetime: a workflow's `# prune: keep=N` marker
  // cannot change mid-sweep, so its source is read at most once. undefined
  // means "no override", and a path is only ever probed for a marker when it
  // is present on the branch.
  const keepByPath = new Map<string, number | undefined>()
  const grace = createBackoff(REFUSED_RETRY_DELAY_MS)
  let dryRounds = 0
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    const workflows = await listWorkflows(repo)
    if (!workflows) {
      logger.fail(
        `[${repo}] Listing workflows failed (gh api /repos/${repo}/actions/workflows). Wanted the workflow inventory; check access/rate limit, then re-run.`,
      )
      result.ok = false
      return result
    }
    const statusById = await classifyWorkflowStatuses({
      branch,
      presenceByPath,
      purgeMatch: cfg.purgeMatch,
      repo,
      workflows,
    })
    if (!statusById) {
      result.ok = false
      return result
    }
    if (pass === 1) {
      reportWorkflowInventory(repo, workflows, statusById)
    }
    const runs = await listAllRuns(repo)
    if (!runs) {
      logger.fail(
        `[${repo}] Listing runs failed (gh api /repos/${repo}/actions/runs). Wanted the run inventory; check access/rate limit, then re-run.`,
      )
      result.ok = false
      return result
    }
    const keepById = await collectWorkflowKeepCounts({
      branch,
      keepByPath,
      repo,
      statusById,
      workflows,
    })
    const doomed = selectRunsToDelete(runs, statusById, cfg.policy, {
      keepById,
    })
    logger.log(
      `[${repo}] round ${pass}: ${doomed.length} of ${runs.length} listed run(s) to prune.`,
    )
    if (doomed.length === 0) {
      // Nothing left to prune — clear any refused snapshot from the prior
      // round, those runs are gone now, however they went.
      result.failed = 0
      break
    }
    if (cfg.dryRun) {
      result.planned = doomed.length
      break
    }
    if (pass === MAX_PASSES) {
      logger.fail(
        `[${repo}] Still ${doomed.length} run(s) doomed after ${MAX_PASSES} rounds. Wanted convergence; re-run to finish the backlog.`,
      )
      result.ok = false
      return result
    }
    const { deleted: passDeleted, refused: passRefused } =
      await sweepDoomedRuns({ doomed, repo })
    result.deleted += passDeleted
    // The refused count is the LAST round's snapshot, not a running sum — a
    // run refused in round N is re-listed and retried in round N+1, and only
    // what still refuses at exit is genuinely left behind.
    result.failed = passRefused
    const nextDryRounds = await awaitRefusedGrace({
      deleted: passDeleted,
      dryRounds,
      grace,
      refused: passRefused,
      repo,
    })
    if (nextDryRounds === undefined) {
      break
    }
    dryRounds = nextDryRounds
  }
  logger.log(
    `[${repo}] done: ${result.deleted} deleted, ${result.failed} refused.`,
  )
  return result
}

async function resolveTargetRepos(config: {
  all: boolean
  repo: string | undefined
}): Promise<string[] | undefined> {
  const cfg = { __proto__: null, ...config } as {
    all: boolean
    repo: string | undefined
  }
  if (cfg.all) {
    const rosterPath = keelReposPath(REPO_ROOT)
    if (!existsSync(rosterPath)) {
      logger.fail(
        `No keel roster at ${rosterPath}. --all needs the cascaded keel-repos.json; use --repo owner/name here.`,
      )
      return undefined
    }
    return parseKeelRepos(readFileSync(rosterPath, 'utf8')).map(
      entry => `${entry.owner}/${entry.name}`,
    )
  }
  if (cfg.repo) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) {
      logger.fail(
        `Invalid --repo value "${cfg.repo}". Wanted owner/name; fix the flag and re-run.`,
      )
      return undefined
    }
    return [cfg.repo]
  }
  const detected = await resolveRepoSlug()
  if (!detected) {
    logger.fail(
      'Could not resolve owner/repo (set GITHUB_REPOSITORY, pass --repo, or run inside a GitHub clone).',
    )
    return undefined
  }
  return [detected]
}

export type PrunePolicyResolution =
  | { readonly kind: 'invalid-keep'; readonly rawKeep: string }
  | { readonly kind: 'resolved'; readonly policy: RetentionPolicy }

/**
 * Turn the raw `--days` / `--keep` CLI values into the retention policy. An
 * explicit `--keep` must parse; a bad one comes back as `invalid-keep` so the
 * caller can fail loud rather than silently pruning on a default. With neither
 * flag the keel keep-default applies, and `--days` alone means count-unbounded
 * age-only retention.
 */
export function resolvePrunePolicy(
  rawDays: string | undefined,
  rawKeep: string | undefined,
): PrunePolicyResolution {
  let keep: number | undefined
  if (rawKeep !== undefined) {
    keep = resolveKeepCount(rawKeep)
    if (keep === undefined) {
      return { kind: 'invalid-keep', rawKeep }
    }
  } else if (rawDays === undefined) {
    keep = KEEP_DEFAULT
  }
  const cutoff =
    rawDays !== undefined
      ? computeCutoff(resolveRetentionDays(rawDays), Date.now())
      : undefined
  return { kind: 'resolved', policy: { cutoff, keep } }
}

export async function main(): Promise<void> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      all: { default: false, type: 'boolean' },
      days: { type: 'string' },
      'dry-run': { default: false, type: 'boolean' },
      keep: { type: 'string' },
      purge: { multiple: true, type: 'string' },
      repo: { type: 'string' },
    },
    strict: false,
  })
  const dryRun = !!values['dry-run']
  const rawDays =
    typeof values['days'] === 'string' ? values['days'] : undefined
  const rawKeep =
    typeof values['keep'] === 'string' ? values['keep'] : undefined
  const resolution = resolvePrunePolicy(rawDays, rawKeep)
  if (resolution.kind === 'invalid-keep') {
    logger.fail(
      `Invalid --keep value "${resolution.rawKeep}". Wanted a non-negative integer; fix the flag and re-run.`,
    )
    process.exitCode = 1
    return
  }
  const { policy } = resolution
  const { keep } = policy

  const rawPurge = values['purge']
  const extraPurge = Array.isArray(rawPurge)
    ? rawPurge.filter((p): p is string => typeof p === 'string')
    : []
  const purgeMatch = buildPurgeMatcher([
    ...PURGE_PATTERNS_DEFAULT,
    ...extraPurge,
  ])

  const repos = await resolveTargetRepos({
    all: !!values['all'],
    repo: typeof values['repo'] === 'string' ? values['repo'] : undefined,
  })
  if (!repos) {
    process.exitCode = 1
    return
  }

  const retention = [
    keep !== undefined ? `newest ${keep}` : '',
    rawDays !== undefined ? `<=${resolveRetentionDays(rawDays)}d` : '',
  ]
    .filter(Boolean)
    .join(' + ')
  logger.log(
    `Pruning ${repos.length} repo(s): keep ${retention} for present workflows; purge purged/absent ones${dryRun ? ' [dry-run]' : ''}.`,
  )

  const failedRepos: string[] = []
  let totalDeleted = 0
  let totalFailed = 0
  let totalPlanned = 0
  let next = 0
  const width = Math.min(CONCURRENCY, repos.length)
  const workers: Array<Promise<void>> = []
  for (let w = 0; w < width; w += 1) {
    workers.push(
      (async () => {
        while (next < repos.length) {
          const repo = repos[next]!
          next += 1
          try {
            const result = await pruneRepo(repo, {
              dryRun,
              policy,
              purgeMatch,
            })
            totalDeleted += result.deleted
            totalFailed += result.failed
            totalPlanned += result.planned
            if (!result.ok) {
              failedRepos.push(repo)
            }
          } catch (e) {
            logger.error(`[${repo}] ${errorMessage(e)}`)
            failedRepos.push(repo)
          }
        }
      })(),
    )
  }
  await Promise.all(workers)

  if (dryRun) {
    logger.success(
      `Dry-run: ${totalPlanned} listed run(s) would be deleted across ${repos.length} repo(s); re-run without --dry-run to delete.`,
    )
  } else {
    logger.success(
      `Pruned ${totalDeleted} workflow run(s) across ${repos.length} repo(s)${totalFailed ? `; ${totalFailed} refused deletion` : ''}.`,
    )
  }
  if (failedRepos.length > 0) {
    logger.fail(
      `Pruning incomplete for ${joinAnd(failedRepos.toSorted())}. Re-run for those repos.`,
    )
    process.exitCode = 1
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'prunes GitHub Actions workflow runs by the keel retention policy',
  help: `Usage: node scripts/vowen/workflow/runs/prune.mts [options]

  --all           prune every keel roster repo (needs keel-repos.json)
  --repo o/name   prune one repo (default: the current clone)
  --keep N        keep the newest N runs per present workflow (default ${KEEP_DEFAULT})
  --days N        also delete runs older than N days
  --purge GLOB    purge every run of matching workflows (repeatable);
                  built-in: ${PURGE_PATTERNS_DEFAULT.join(', ')}
  --dry-run       report what would be deleted without deleting`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
