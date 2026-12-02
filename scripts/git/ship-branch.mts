#!/usr/bin/env node
/**
 * @file Explicit state-machine CLI to lint, stage, commit/amend/squash, check
 *   for remote origin drift, and force-with-lease push the current branch.
 */

import { spawnSync } from 'node:child_process'
import process from 'node:process'

import { isMainModule, runMain } from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'
import { createStateMachine } from '../../src/vowen/state-machine.mts'

export const scriptMeta: ScriptMeta = {
  describe:
    'Format, commit, optionally squash, check origin drift, and force-push the current branch',
  help: 'Usage: node scripts/git/ship-branch.mts [--message "<msg>" | --no-edit] [--squash] [--root] [--no-push] [--dry-run] [--json]',
  json: true,
  intents: [
    'commit everything and push',
    'squash commits and force push',
    'ship branch',
  ],
  replaces: [
    'git commit --amend && git push --force*',
    'git commit --amend && git push -f*',
  ],
}

export const SHIP_BRANCH_STATES = Object.freeze({
  INIT: 'init',
  INSPECTING: 'inspecting',
  PLANNING: 'planning',
  EXECUTING: 'executing',
  DRY_RUN: 'dry-run',
  NOOP: 'noop',
  PREFLIGHT_FAILED: 'preflight-failed',
  DONE: 'done',
  FAILED: 'failed',
} as const)

export type ShipBranchState =
  (typeof SHIP_BRANCH_STATES)[keyof typeof SHIP_BRANCH_STATES]

export const SHIP_BRANCH_TRANSITIONS: Readonly<
  Record<ShipBranchState, readonly ShipBranchState[]>
> = Object.freeze({
  init: ['inspecting'],
  inspecting: ['planning', 'preflight-failed'],
  planning: ['executing', 'dry-run', 'noop'],
  executing: ['done', 'failed'],
  'dry-run': [],
  noop: [],
  'preflight-failed': [],
  done: [],
  failed: [],
})

export interface ShipBranchOptions {
  dryRun: boolean
  json: boolean
  squash: boolean
  squashRoot: boolean
  noPush: boolean
  noEdit: boolean
  message: string
}

export interface RepoSnapshot {
  dirty: boolean
  commitCount: number
  rootSha: string
  branch: string
  headSha: string
  localOriginSha: string | null
  remoteOriginSha: string | null
}

export type CommandStep = readonly [string, readonly string[]]

export interface ShipBranchDeps {
  capture: (
    cmd: string,
    args: readonly string[],
  ) => { status: number; stdout: string; stderr: string }
  exec: (cmd: string, args: readonly string[]) => number
}

export interface ShipBranchResult {
  ok: boolean
  state: ShipBranchState
  dryRun: boolean
  squash: boolean
  pushed: boolean
  noop: boolean
  steps: string[]
  failed?: string
  status?: number
  error?: string
}

function defaultDeps(json = false): ShipBranchDeps {
  return {
    capture: (cmd, args) => {
      const res = spawnSync(cmd, [...args], { encoding: 'utf8' })
      return {
        status: res.status ?? 1,
        stdout: res.stdout ?? '',
        stderr: res.stderr ?? '',
      }
    },
    exec: (cmd, args) => {
      const res = spawnSync(cmd, [...args], {
        stdio: json ? ['inherit', 'pipe', 'inherit'] : 'inherit',
      })
      return res.status ?? 1
    },
  }
}

export function parseShipBranchArgs(
  argv: readonly string[],
): ShipBranchOptions {
  const msgIdx = argv.indexOf('--message')
  const message =
    msgIdx !== -1 && argv[msgIdx + 1] ? argv[msgIdx + 1]! : 'chore: update'
  return {
    dryRun: argv.includes('--dry-run'),
    json: argv.includes('--json'),
    squash: argv.includes('--squash'),
    squashRoot: argv.includes('--root'),
    noPush: argv.includes('--no-push'),
    noEdit: argv.includes('--no-edit'),
    message,
  }
}

export function inspectRepoSnapshot(
  deps: ShipBranchDeps,
  noPush: boolean,
): RepoSnapshot {
  const statusRes = deps.capture('git', ['status', '--porcelain'])
  const dirty = statusRes.stdout.trim().length > 0

  const countRes = deps.capture('git', ['rev-list', '--count', 'HEAD'])
  const parsedCount = Number.parseInt(countRes.stdout.trim(), 10)
  const commitCount = Number.isFinite(parsedCount) ? parsedCount : 0

  const rootRes = deps.capture('git', ['rev-list', '--max-parents=0', 'HEAD'])
  const rootSha = rootRes.stdout.trim().split('\n')[0]?.trim() ?? ''

  const branchRes = deps.capture('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
  const branch = branchRes.stdout.trim()

  const headRes = deps.capture('git', ['rev-parse', 'HEAD'])
  const headSha = headRes.stdout.trim()

  let localOriginSha: string | null = null
  let remoteOriginSha: string | null = null
  if (!noPush && branch && branch !== 'HEAD') {
    const localRef = deps.capture('git', [
      'rev-parse',
      '--verify',
      `refs/remotes/origin/${branch}`,
    ])
    if (localRef.status === 0 && localRef.stdout.trim()) {
      localOriginSha = localRef.stdout.trim()
    }
    const remoteRef = deps.capture('git', [
      'ls-remote',
      '--heads',
      'origin',
      `refs/heads/${branch}`,
    ])
    if (remoteRef.status === 0 && remoteRef.stdout.trim()) {
      const sha = remoteRef.stdout.trim().split(/\s+/u)[0]
      if (sha && /^[a-f0-9]{40}$/iu.test(sha)) {
        remoteOriginSha = sha
      }
    }
  }

  return {
    dirty,
    commitCount,
    rootSha,
    branch,
    headSha,
    localOriginSha,
    remoteOriginSha,
  }
}

export function checkOriginDrift(
  snapshot: RepoSnapshot,
  noPush: boolean,
): string | undefined {
  if (noPush || !snapshot.remoteOriginSha) {
    return undefined
  }
  if (!snapshot.localOriginSha) {
    return `origin/${snapshot.branch} exists on remote (${snapshot.remoteOriginSha.slice(0, 7)}) without a local tracking ref; run git fetch origin before pushing.`
  }
  if (snapshot.remoteOriginSha !== snapshot.localOriginSha) {
    return `origin/${snapshot.branch} drifted (${snapshot.localOriginSha.slice(0, 7)} -> ${snapshot.remoteOriginSha.slice(0, 7)}); run git fetch origin before pushing.`
  }
  return undefined
}

function appendDirtyStageSteps(steps: CommandStep[], dirty: boolean): void {
  if (!dirty) {
    return
  }
  steps.push(['pnpm', ['run', 'lint:fix']])
  steps.push(['git', ['add', '-A']])
}

function appendPushStep(steps: CommandStep[], shouldPush: boolean): void {
  if (shouldPush) {
    steps.push(['git', ['push', '--force-with-lease']])
  }
}

function planSquashRootSteps(
  snapshot: RepoSnapshot,
  options: ShipBranchOptions,
  amendArgs: string[],
): CommandStep[] {
  const steps: CommandStep[] = []
  appendDirtyStageSteps(steps, snapshot.dirty)
  if (snapshot.commitCount <= 1) {
    steps.push(['git', amendArgs])
  } else if (snapshot.rootSha) {
    steps.push(['git', ['reset', '--soft', snapshot.rootSha]])
    steps.push(['git', amendArgs])
  }
  appendPushStep(steps, !options.noPush)
  return steps
}

function planSquashMainSteps(
  snapshot: RepoSnapshot,
  options: ShipBranchOptions,
): CommandStep[] {
  const steps: CommandStep[] = []
  appendDirtyStageSteps(steps, snapshot.dirty)
  steps.push(['git', ['reset', '--soft', 'origin/main']])
  steps.push([
    'git',
    options.noEdit
      ? ['commit', '--reuse-message=ORIG_HEAD']
      : ['commit', '-m', options.message],
  ])
  appendPushStep(steps, !options.noPush)
  return steps
}

export function planShipBranchSteps(
  snapshot: RepoSnapshot,
  options: ShipBranchOptions,
): CommandStep[] {
  const amendArgs = options.noEdit
    ? ['commit', '--amend', '--no-edit']
    : ['commit', '--amend', '-m', options.message]
  const needsPush =
    !options.noPush &&
    Boolean(snapshot.headSha) &&
    snapshot.headSha !== snapshot.localOriginSha

  if (!snapshot.dirty && snapshot.commitCount <= 1) {
    const steps: CommandStep[] = []
    appendPushStep(steps, needsPush)
    return steps
  }
  if (options.squash && options.squashRoot) {
    return planSquashRootSteps(snapshot, options, amendArgs)
  }
  if (options.squash) {
    return planSquashMainSteps(snapshot, options)
  }

  const steps: CommandStep[] = []
  if (snapshot.dirty) {
    appendDirtyStageSteps(steps, true)
    steps.push([
      'git',
      options.noEdit
        ? ['commit', '--amend', '--no-edit']
        : ['commit', '-m', options.message],
    ])
  }
  appendPushStep(steps, !options.noPush && (snapshot.dirty || needsPush))
  return steps
}

export function runShipBranch(
  options: ShipBranchOptions,
  deps: ShipBranchDeps = defaultDeps(options.json),
): ShipBranchResult {
  const fsm = createStateMachine(
    SHIP_BRANCH_STATES.INIT,
    SHIP_BRANCH_TRANSITIONS,
  )
  fsm.transition(SHIP_BRANCH_STATES.INSPECTING)

  const snapshot = inspectRepoSnapshot(deps, options.noPush)
  const driftError = checkOriginDrift(snapshot, options.noPush)
  if (driftError) {
    fsm.transition(SHIP_BRANCH_STATES.PREFLIGHT_FAILED)
    return {
      ok: false,
      state: fsm.current(),
      dryRun: options.dryRun,
      squash: options.squash,
      pushed: false,
      noop: false,
      steps: [],
      error: driftError,
    }
  }

  fsm.transition(SHIP_BRANCH_STATES.PLANNING)
  const steps = planShipBranchSteps(snapshot, options)
  const renderedSteps = steps.map(([cmd, args]) => `${cmd} ${args.join(' ')}`)

  if (steps.length === 0) {
    fsm.transition(SHIP_BRANCH_STATES.NOOP)
    return {
      ok: true,
      state: fsm.current(),
      dryRun: options.dryRun,
      squash: options.squash,
      pushed: false,
      noop: true,
      steps: [],
    }
  }

  if (options.dryRun) {
    fsm.transition(SHIP_BRANCH_STATES.DRY_RUN)
    return {
      ok: true,
      state: fsm.current(),
      dryRun: true,
      squash: options.squash,
      pushed: false,
      noop: false,
      steps: renderedSteps,
    }
  }

  fsm.transition(SHIP_BRANCH_STATES.EXECUTING)
  for (const [cmd, args] of steps) {
    const status = deps.exec(cmd, args)
    if (status !== 0) {
      fsm.transition(SHIP_BRANCH_STATES.FAILED)
      return {
        ok: false,
        state: fsm.current(),
        dryRun: false,
        squash: options.squash,
        pushed: false,
        noop: false,
        steps: renderedSteps,
        failed: `${cmd} ${args.join(' ')}`,
        status,
      }
    }
  }

  fsm.transition(SHIP_BRANCH_STATES.DONE)
  return {
    ok: true,
    state: fsm.current(),
    dryRun: false,
    squash: options.squash,
    pushed: !options.noPush,
    noop: false,
    steps: renderedSteps,
  }
}

export function main(
  argv = process.argv.slice(2),
  deps?: ShipBranchDeps,
): number {
  const options = parseShipBranchArgs(argv)
  const result = runShipBranch(options, deps)
  if (options.json) {
    console.log(JSON.stringify(result))
  } else if (result.error) {
    console.error(`[ship-branch] ${result.error}`)
  } else if (result.failed) {
    console.error(
      `[ship-branch] step failed (exit ${result.status ?? 1}): ${result.failed}`,
    )
  } else if (result.noop) {
    console.log('[ship-branch] noop: working tree clean with nothing to ship.')
  }
  return result.ok ? 0 : (result.status ?? 1)
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
