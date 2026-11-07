import process from 'node:process'

import { isCI } from '@fleet/lib-stable/env/ci'
import { gitSpawn } from '@fleet/lib-stable/git/exec'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../../paths.mts'
import {
  clearPendingPush,
  readPendingPush,
} from '../../../../.claude/hooks/vowen/_shared/push-green.mts'
import type { PendingPush } from '../../../../.claude/hooks/vowen/_shared/push-green.mts'
import { waitForExactCiRun } from '../fix/delivery.mts'
import { readCiWorkflowPolicy } from '../workflow-source.mts'
import {
  buildRemoteCiLsRemoteArgs,
  parseRemoteCiGitHubPushUrl,
  resolveRemoteCiTarget,
} from './remote-target.mts'
import type { RemoteCiTarget } from './remote-target.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { installChildTeardown } from '../../process/lifecycle.mts'
import { resolvePnpmCommand } from '../../process/pnpm-command.mts'
import {
  getScriptArgs,
  scriptStdio,
  writeScriptStdout,
} from '../../process/script-output.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import type { CiRunProgress } from '../fix/wait.mts'

const VERIFY_REMOTE_RETARGET_ATTEMPTS = 5

export type CiGateStage =
  | 'check'
  | 'quality'
  | 'test'
  | 'cover-shard'
  | 'cover-aggregate'
  | 'template'

export interface CiGatePhase {
  readonly args: readonly string[]
  readonly command: string
  readonly id: string
  readonly disposition?: 'required' | 'advisory' | undefined
}

export interface CiGatePhaseResult extends CiGatePhase {
  readonly exitCode: number
}

export interface CiGateRunner {
  run(phase: CiGatePhase): Promise<number>
}

const STAGES = new Set<CiGateStage>([
  'check',
  'cover-aggregate',
  'cover-shard',
  'quality',
  'template',
  'test',
])

function isValidCoverageShard(value: string): boolean {
  // Match a positive one-based index and total separated by a slash.
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value)
  if (!match) {
    return false
  }
  const index = Number(match[1])
  const count = Number(match[2])
  return (
    Number.isSafeInteger(index) &&
    Number.isSafeInteger(count) &&
    index > 0 &&
    count > 0 &&
    index <= count
  )
}

const defaultRunner: CiGateRunner = {
  async run(phase) {
    const invocation =
      phase.command === 'pnpm' ? resolvePnpmCommand([...phase.args]) : phase
    const result = await spawn(invocation.command, invocation.args, {
      cwd: REPO_ROOT,
      stdio: scriptStdio('inherit'),
      throws: false,
    })
    return result.code
  },
}

function packageScriptPhase(id: string, script: string): CiGatePhase {
  return { args: ['run', script], command: 'pnpm', id }
}

function templatePhases(hasScript: (name: string) => boolean): CiGatePhase[] {
  return hasScript('template:check')
    ? [packageScriptPhase('template:check', 'template:check')]
    : []
}

function qualityPhases(hasScript: (name: string) => boolean): CiGatePhase[] {
  const names = [
    'lint',
    'format:check',
    'check:dogfood-lint',
    'template:check:format',
    'check:scripts-tested',
  ]
  const qualityChecks = hasScript('check')
    ? [
        {
          args: ['run', 'check', '--category=quality'],
          command: 'pnpm',
          id: 'check:quality',
        },
      ]
    : []

  return [
    ...qualityChecks,
    ...names
      .filter(hasScript)
      .map(name =>
        name === 'lint'
          ? { args: ['run', 'lint', '--all'], command: 'pnpm', id: name }
          : packageScriptPhase(name, name),
      ),
  ].map(phase => ({ ...phase, disposition: 'advisory' as const }))
}

export function buildCiGatePlan(config: {
  readonly hasScript: (name: string) => boolean
  readonly hasTemplate: boolean
  readonly shard?: string | undefined
  readonly shards?: string | undefined
  readonly stage?: CiGateStage | undefined
}): CiGatePhase[] {
  if (config.stage === 'check') {
    return [
      {
        args: ['run', 'check', '--all', '--release'],
        command: 'pnpm',
        id: 'check',
      },
    ]
  }
  if (config.stage === 'test') {
    return [{ args: ['test', '--ci'], command: 'pnpm', id: 'test' }]
  }
  if (config.stage === 'quality') {
    return qualityPhases(config.hasScript)
  }
  if (config.stage === 'cover-shard') {
    return [
      {
        args: [
          'run',
          'cover:shard',
          ...(config.shard ? [`--shard=${config.shard}`] : []),
        ],
        command: 'pnpm',
        id: 'cover-shard',
      },
    ]
  }
  if (config.stage === 'cover-aggregate') {
    return [
      {
        args: [
          'run',
          'cover:aggregate',
          ...(config.shards ? [`--shards=${config.shards}`] : []),
        ],
        command: 'pnpm',
        id: 'cover-aggregate',
      },
    ]
  }
  const build = config.hasScript('build')
    ? [packageScriptPhase('build', 'build')]
    : []
  const template = config.hasTemplate ? templatePhases(config.hasScript) : []
  if (config.stage === 'template') {
    return [...build, ...template]
  }
  return [
    ...build,
    {
      args: ['run', 'check', '--all', '--release'],
      command: 'pnpm',
      id: 'check',
    },
    { args: ['test', '--ci'], command: 'pnpm', id: 'test' },
    ...template,
    ...qualityPhases(config.hasScript),
  ]
}

export function parseCiGateArgs(argv: readonly string[]): {
  readonly branch?: string | undefined
  readonly remote: boolean
  readonly shard?: string | undefined
  readonly shards?: string | undefined
  readonly stage?: CiGateStage | undefined
} {
  const state: {
    branch?: string | undefined
    remote: boolean
    shard?: string | undefined
    shards?: string | undefined
    stage?: CiGateStage | undefined
  } = { remote: false }
  for (const arg of argv) {
    applyCiGateArg(state, arg)
  }
  validateCiGateOptions(state)
  return {
    ...(state.branch ? { branch: state.branch } : {}),
    ...(state.stage ? { stage: state.stage } : {}),
    ...(state.shard ? { shard: state.shard } : {}),
    ...(state.shards ? { shards: state.shards } : {}),
    remote: state.remote,
  }
}

function validateCiGateOptions(state: {
  branch?: string | undefined
  remote: boolean
  shard?: string | undefined
  shards?: string | undefined
  stage?: CiGateStage | undefined
}): void {
  validateRemoteOptions(state)
  validateCoverageOptions(state)
}

function validateRemoteOptions(state: {
  branch?: string | undefined
  remote: boolean
  shard?: string | undefined
  shards?: string | undefined
  stage?: CiGateStage | undefined
}): void {
  if (
    (state.branch !== undefined && (!state.branch || !state.remote)) ||
    (state.remote && (state.stage !== undefined || state.shard || state.shards))
  ) {
    throw new Error(
      'CI gates blocked. Where: remote options. Saw: conflicting or empty arguments; wanted --remote with an optional --branch=name. Fix: pass remote options alone or select one local stage.',
    )
  }
}

function validateCoverageOptions(state: {
  remote: boolean
  shard?: string | undefined
  shards?: string | undefined
  stage?: CiGateStage | undefined
}): void {
  validateCoverageStage(state)
  validateCoverageShard(state)
  validateCoverageShardCount(state)
  validateRequiredCoverageOption(state)
}

function validateCoverageStage(state: {
  shard?: string | undefined
  shards?: string | undefined
  stage?: CiGateStage | undefined
}): void {
  if (state.stage === undefined && (state.shard || state.shards)) {
    throw new Error(
      'CI gates blocked. Where: coverage options. Saw: a shard count without its stage; wanted --stage=cover-shard or --stage=cover-aggregate. Fix: select the matching coverage stage.',
    )
  }
}

function validateCoverageShard(state: {
  shard?: string | undefined
  stage?: CiGateStage | undefined
}): void {
  if (
    state.shard !== undefined &&
    (state.stage !== 'cover-shard' || !isValidCoverageShard(state.shard))
  ) {
    throw new Error(
      'CI gates blocked. Where: --shard. Saw: invalid value or stage; wanted <index>/<count> with cover-shard. Fix: pass --stage=cover-shard --shard=<index>/<count>.',
    )
  }
}

function validateCoverageShardCount(state: {
  shards?: string | undefined
  stage?: CiGateStage | undefined
}): void {
  if (
    state.shards !== undefined &&
    (state.stage !== 'cover-aggregate' ||
      !/^[1-9]\d*$/.test(state.shards) ||
      !Number.isSafeInteger(Number(state.shards)))
  ) {
    throw new Error(
      'CI gates blocked. Where: --shards. Saw: invalid value or stage; wanted a positive count with cover-aggregate. Fix: pass --stage=cover-aggregate --shards=<count>.',
    )
  }
}

function validateRequiredCoverageOption(state: {
  shard?: string | undefined
  shards?: string | undefined
  stage?: CiGateStage | undefined
}): void {
  if (state.stage === 'cover-shard' && state.shard === undefined) {
    throw new Error(
      'CI gates blocked. Where: cover-shard stage. Saw: no --shard; wanted an explicit index and count. Fix: pass --shard=<index>/<count>.',
    )
  }
  if (state.stage === 'cover-aggregate' && state.shards === undefined) {
    throw new Error(
      'CI gates blocked. Where: cover-aggregate stage. Saw: no --shards; wanted the number of coverage shards. Fix: pass --shards=<count>.',
    )
  }
}

function applyCiGateArg(
  state: {
    branch?: string | undefined
    remote: boolean
    shard?: string | undefined
    shards?: string | undefined
    stage?: CiGateStage | undefined
  },
  arg: string,
): void {
  if (arg === '--json') {
    return
  }
  if (arg.startsWith('--stage=')) {
    const value = arg.slice('--stage='.length)
    if (!STAGES.has(value as CiGateStage) || state.stage) {
      throw new Error(
        `CI gates blocked. Where: --stage. Saw: ${value || 'empty'}; wanted one of check, test, cover-shard, cover-aggregate, or template exactly once. Fix: pass one supported --stage value.`,
      )
    }
    state.stage = value as CiGateStage
    return
  }
  if (arg.startsWith('--branch=')) {
    if (state.branch !== undefined) {
      throw new Error(
        'CI gates blocked. Where: --branch. Saw: repeated option; wanted one target branch. Fix: pass --branch once.',
      )
    }
    state.branch = arg.slice('--branch='.length)
    return
  }
  if (arg.startsWith('--shard=')) {
    if (state.shard !== undefined) {
      throw new Error(
        'CI gates blocked. Where: --shard. Saw: repeated option; wanted one shard index and count. Fix: pass --shard once.',
      )
    }
    state.shard = arg.slice('--shard='.length)
    return
  }
  if (arg.startsWith('--shards=')) {
    if (state.shards !== undefined) {
      throw new Error(
        'CI gates blocked. Where: --shards. Saw: repeated option; wanted one shard count. Fix: pass --shards once.',
      )
    }
    state.shards = arg.slice('--shards='.length)
    return
  }
  if (arg === '--verify-remote') {
    throw new Error(
      'CI gates blocked. Where: remote option. Saw: --verify-remote; wanted --remote. Fix: use --remote to inspect pushed CI.',
    )
  }
  if (arg === '--remote') {
    if (state.remote) {
      throw new Error(
        'CI gates blocked. Where: remote option. Saw: repeated --remote; wanted one remote selector. Fix: pass --remote once.',
      )
    }
    state.remote = true
    return
  }
  throw new Error(
    `CI gates blocked. Where: command arguments. Saw: ${arg}; wanted --stage, --remote, or a coverage option for its matching stage. Fix: remove the argument or use its dedicated command.`,
  )
}

export async function runCiGatePlan(
  phases: readonly CiGatePhase[],
  options: {
    readonly onStatus?: ((status: string) => void) | undefined
    readonly runner?: CiGateRunner | undefined
  } = {},
): Promise<ScriptResult> {
  const runner = options.runner ?? defaultRunner
  const onStatus = options.onStatus ?? reportCiGateStatus
  const results: CiGatePhaseResult[] = []
  for (let index = 0; index < phases.length; index += 1) {
    const phase = phases[index]!
    onStatus(`[ci:gates] ${index + 1}/${phases.length} ${phase.id}: started.\n`)
    const exitCode = await runner.run(phase)
    results.push({ ...phase, exitCode })
    onStatus(
      `[ci:gates] ${index + 1}/${phases.length} ${phase.id}: ${exitCode === 0 ? 'passed' : phase.disposition === 'advisory' ? 'advisory findings' : 'failed'}.\n`,
    )
    if (exitCode !== 0 && phase.disposition !== 'advisory') {
      return {
        exitCode,
        data: { phases: results },
        error: `CI gates failed. Where: ${phase.id}. Saw: exit ${exitCode}; wanted: exit 0. Fix: use the retained command diagnostics to repair this phase, then rerun it.`,
      }
    }
  }
  return { exitCode: 0, data: { phases: results } }
}

function reportCiGateStatus(status: string): void {
  writeScriptStdout(status)
}

function hasPackageScript(name: string): boolean {
  const manifest = process
    .getBuiltinModule('node:module')
    .createRequire(import.meta.url)(`${REPO_ROOT}/package.json`) as {
    scripts?: Record<string, string> | undefined
  }
  return typeof manifest.scripts?.[name] === 'string'
}

function successfulCommandOutput(result: {
  code: number | null
  stdout?: unknown | undefined
}): string {
  return result.code === 0 ? String(result.stdout ?? '').trim() : ''
}

async function readRemoteCiTarget(
  pending: PendingPush | undefined,
  requestedBranch: string | undefined,
): Promise<{ repo: string; target: RemoteCiTarget }> {
  const {
    0: branchResult,
    1: headResult,
    2: originResult,
  } = await Promise.all([
    // gitSpawn returns a non-zero status rather than throwing, which these
    // three need: a detached HEAD has no symbolic-ref.
    gitSpawn(['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      cwd: REPO_ROOT,
      stdioString: true,
    }),
    gitSpawn(['rev-parse', '--verify', 'HEAD'], {
      cwd: REPO_ROOT,
      stdioString: true,
    }),
    // `--push` is load-bearing: a repo whose push URL differs from its fetch
    // URL would report the wrong destination, so originRemoteUrl does not fit.
    gitSpawn(['remote', 'get-url', '--push', 'origin'], {
      cwd: REPO_ROOT,
      stdioString: true,
    }),
  ])
  const currentBranch = successfulCommandOutput(branchResult)
  const localSha = successfulCommandOutput(headResult)
  const originUrl = successfulCommandOutput(originResult)
  const repo = parseRemoteCiGitHubPushUrl(originUrl)
  if (!repo) {
    throw new Error(
      'CI gates blocked. Where: repository identity. Saw: no GitHub origin push URL; wanted the repository that received the push. Fix: configure origin push access and retry inside the pushed checkout.',
    )
  }
  const branch = requestedBranch ?? currentBranch
  const remoteResult = await spawn(
    'git',
    buildRemoteCiLsRemoteArgs(originUrl, branch),
    { cwd: REPO_ROOT, stdioString: true, throws: false },
  )
  const remoteLine =
    successfulCommandOutput(remoteResult).split(/\r?\n/)[0] ?? ''
  const remoteSha = remoteLine.endsWith(`\trefs/heads/${branch}`)
    ? remoteLine.slice(0, 40)
    : ''
  const pendingIsAncestor =
    pending?.branch === branch && pending.sha !== remoteSha
      ? (
          await spawn(
            'git',
            ['merge-base', '--is-ancestor', pending.sha, remoteSha],
            { cwd: REPO_ROOT, stdioString: true, throws: false },
          )
        ).code === 0
      : undefined
  const resolved = {
    __proto__: null,
    repo,
    target: resolveRemoteCiTarget({
      currentBranch,
      localSha,
      pending,
      pendingIsAncestor,
      remoteSha,
      requestedBranch,
    }),
  } satisfies {
    readonly __proto__: null
    readonly repo: string
    readonly target: RemoteCiTarget
  }
  return resolved
}

async function verifyRemoteCi(
  requestedBranch: string | undefined,
  onStatus: (status: string) => void,
): Promise<ScriptResult> {
  let lastError: unknown
  let previousRevision: string | undefined

  for (let attempt = 0; attempt < VERIFY_REMOTE_RETARGET_ATTEMPTS; attempt++) {
    try {
      const pending = readPendingPush(REPO_ROOT)
      const { repo, target } = await readRemoteCiTarget(
        pending,
        requestedBranch,
      )

      // If retried and target unchanged, rethrow saved error.
      if (
        previousRevision !== undefined &&
        previousRevision === target.revision
      ) {
        throw lastError
      }
      previousRevision = target.revision

      if (
        target.pendingSha !== undefined &&
        pending?.verificationPolicy !== 'focused-tests'
      ) {
        throw new Error(
          `CI gates blocked. Where: pending SHA ${target.pendingSha}. Saw: no focused-tests verification policy; wanted exact CI evidence for focused tests. Fix: repair the pending receipt before clearing it.`,
        )
      }

      const runId = await waitForExactCiRun({
        branch: target.branch,
        repo,
        policy: readCiWorkflowPolicy(
          { owner: repo.split('/')[0] ?? '', repo: repo.split('/')[1] ?? '' },
          target.revision,
        ),
        ...(target.pendingSha === undefined ? {} : { requiredJobs: ['Check'] }),
        sha: target.revision,
        onProgress: progress => reportRemoteCiProgress(progress, onStatus),
      })
      onStatus(`[ci:gates] Actions run ${runId} passed the required checks.\n`)

      const current = await readRemoteCiTarget(pending, requestedBranch)
      if (current.target.revision !== target.revision) {
        throw new Error(
          'CI target changed. Where: remote verification. Saw: a new pushed revision; wanted the tested SHA. Fix: verify the new revision.',
        )
      }
      if (target.pendingSha) {
        clearPendingPush(REPO_ROOT, target.pendingSha, target.branch)
      }
      return {
        exitCode: 0,
        data: {
          branch: target.branch,
          remoteVerified: true,
          revision: target.revision,
        },
      }
    } catch (e) {
      lastError = e
    }
  }

  throw lastError
}

export async function main(
  options: {
    readonly argv?: readonly string[] | undefined
    readonly onStatus?: ((status: string) => void) | undefined
  } = {},
): Promise<ScriptResult> {
  const argv = options.argv ?? getScriptArgs()
  const parsed = parseCiGateArgs(argv)
  validateCiGateInvocation(parsed, isCI() ? 'ci' : 'local')
  const onStatus = options.onStatus ?? reportCiGateStatus
  if (parsed.remote) {
    return verifyRemoteCi(parsed.branch, onStatus)
  }
  return runCiGatePlan(
    buildCiGatePlan({
      hasScript: hasPackageScript,
      hasTemplate: hasPackageScript('template:check'),
      shard: parsed.shard,
      shards: parsed.shards,
      stage: parsed.stage,
    }),
    { onStatus },
  )
}

export function validateCiGateInvocation(
  parsed: ReturnType<typeof parseCiGateArgs>,
  environment: 'ci' | 'local',
): void {
  if (environment === 'ci' && !parsed.remote && parsed.stage === undefined) {
    throw new Error(
      'CI gates blocked. Where: local invocation in CI. Saw: no --stage; wanted one explicit CI gate stage. Fix: pass --stage=<stage> or use --remote to inspect pushed CI.',
    )
  }
}

function reportRemoteCiProgress(
  progress: CiRunProgress,
  onStatus: (status: string) => void,
): void {
  if (progress.phase === 'start') {
    onStatus(
      `[ci:gates] Waiting for Actions run for ${progress.sha} on ${progress.branch}.\n`,
    )
    return
  }
  if (progress.phase === 'discover') {
    onStatus(
      `[ci:gates] No Actions run found for ${progress.sha} yet (${progress.attempt}/${progress.attempts}).\n`,
    )
    return
  }
  onStatus(`[ci:gates] Actions run ${progress.runId}: ${progress.status}.\n`)
}

const SCRIPT_META: ScriptMeta = {
  describe: 'runs structured local and remote CI gate stages once',
  help: `Usage: pnpm run ci:gates
       pnpm run ci:gates --stage=<stage>
       pnpm run ci:gates --stage=cover-shard --shard=<index>/<count>
       pnpm run ci:gates --stage=cover-aggregate --shards=<count>
       pnpm run ci:gates --remote [--branch=<name>]

Stages: check, test, cover-shard, cover-aggregate, template.
Without --stage, runs the complete local gate plan. In CI, local runs require --stage.
Use --remote to check CI for the exact pushed revision.
CI checks the current pushed revision. A replaced-history receipt clears after that revision passes.
Agent and CI reporters control progress.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
