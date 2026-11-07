import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { buildCiGatePlan, runCiGatePlan } from '../gates/run.mts'
import { runFix } from '../../fix/run.mts'
import { buildFixSteps } from '../../fix/steps.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { installChildTeardown } from '../../process/lifecycle.mts'
import {
  getScriptArgs,
  writeScriptStdout,
} from '../../process/script-output.mts'
import { runMain } from '../../process/main/run.mts'
import { readResumableCiFix } from './resume.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import type { FixContext, FixReceipt, FixStep } from '../../fix/plan.mts'
import {
  ciFixDeliveryConfig,
  deliverCiFix,
  readCiFixSnapshot,
} from './delivery.mts'
import type { CiFixSnapshot } from './delivery.mts'
import type { CiRunProgress } from './wait.mts'

export interface CiFixPhaseResult {
  readonly exitCode: number
  readonly id: string
}

export interface CiFixReceipt {
  readonly branch?: string | undefined
  readonly delivered: boolean
  readonly deliveryError?: string | undefined
  readonly diagnosticsPath: string
  readonly exitCode: number
  readonly phases: readonly CiFixPhaseResult[]
  readonly remoteVerified: boolean
  readonly repair: FixReceipt
  readonly revision?: string | undefined
  readonly runId?: number | undefined
  readonly changedFiles: readonly string[]
  readonly verifiedSnapshot?: string | undefined
}

export interface CiFixRunner {
  assertClean(): Promise<void>
  gates?(): Promise<readonly CiFixPhaseResult[]>
  prepare?(): Promise<readonly CiFixPhaseResult[]>
  repair(): Promise<FixReceipt>
  snapshot(
    generatedArtifacts?: readonly string[] | undefined,
  ): Promise<CiFixSnapshot>
  resume?(
    branch: string,
    diagnosticsPath: string,
  ): Promise<CiFixReceipt | undefined>
  test(): Promise<number>
  deliver?(
    branch: string,
    receipt: CiFixReceipt,
  ): Promise<{
    readonly changedFiles: readonly string[]
    readonly revision: string
    readonly runId?: number | undefined
  }>
}

const MAX_CI_FIX_ATTEMPTS = 3

function reportCiFixProgress(progress: CiRunProgress): void {
  if (progress.phase === 'start') {
    writeScriptStdout(
      `[ci:fix] Waiting for Actions run for ${progress.sha} on ${progress.branch}.\n`,
    )
    return
  }
  if (progress.phase === 'discover') {
    writeScriptStdout(
      `[ci:fix] No Actions run found for ${progress.sha} yet (${progress.attempt}/${progress.attempts}).\n`,
    )
    return
  }
  writeScriptStdout(
    `[ci:fix] Actions run ${progress.runId}: ${progress.status}.\n`,
  )
}

export function buildCiFixRepairSteps(context: FixContext): FixStep[] {
  return buildFixSteps(context).filter(step => step.id !== 'sweep:repair')
}

export function parseCiFixArgs(argv: readonly string[]): {
  readonly branch?: string | undefined
  readonly deliver: boolean
} {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    strict: true,
    options: {
      branch: { type: 'string' },
      deliver: { default: false, type: 'boolean' },
      json: { default: false, type: 'boolean' },
    },
  })
  if (values.branch !== undefined && values.branch.trim() === '') {
    throw new Error(
      'CI fix blocked. Where: --branch. Saw: empty branch; wanted a branch name. Fix: pass the source branch or omit --branch.',
    )
  }
  if (values.deliver && !values.branch) {
    throw new Error(
      'CI fix blocked. Where: delivery options. Saw: --deliver without --branch; wanted an explicit source branch. Fix: pass --branch with --deliver.',
    )
  }
  return {
    ...(values.branch ? { branch: values.branch } : {}),
    deliver: values.deliver,
  }
}

export function ciFixDiagnosticsPath(
  options: { readonly root?: string | undefined } = {},
): string {
  const root = options.root ?? REPO_ROOT
  return path.join(root, '.cache', 'keel', 'ci', 'fix')
}

function saveCiFixReceipt(receipt: CiFixReceipt): void {
  mkdirSync(receipt.diagnosticsPath, { recursive: true })
  const destination = path.join(receipt.diagnosticsPath, 'receipt.json')
  const temporary = `${destination}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(receipt)}\n`, { mode: 0o600 })
  renameSync(temporary, destination)
  const output = getEnvValue('GITHUB_OUTPUT')
  if (output) {
    appendFileSync(output, `diagnostics-path=${receipt.diagnosticsPath}\n`)
  }
}

async function runCiFixGateGroup(
  build: boolean,
): Promise<readonly CiFixPhaseResult[]> {
  const require = process
    .getBuiltinModule('node:module')
    .createRequire(import.meta.url)
  const manifest = require(`${REPO_ROOT}/package.json`) as {
    scripts?: Record<string, string> | undefined
  }
  const phases = buildCiGatePlan({
    hasScript: name => typeof manifest.scripts?.[name] === 'string',
    hasTemplate: existsSync(path.join(REPO_ROOT, 'template')),
  }).filter(phase => (phase.id === 'build') === build)
  if (phases.length === 0 && build) {
    return []
  }
  const result = await runCiGatePlan(phases)
  return (result.data as { phases: CiFixPhaseResult[] }).phases
}

const defaultRunner: CiFixRunner = {
  async assertClean() {
    const result = await spawn('git', ['status', '--porcelain'], {
      cwd: REPO_ROOT,
      stdioString: true,
      throws: false,
    })
    if (result.code !== 0 || String(result.stdout ?? '').trim() !== '') {
      throw new Error(
        'CI delivery blocked. Where: starting worktree. Saw: existing changes or unreadable status; wanted a clean source checkout. Fix: preserve unrelated work and retry delivery in an isolated checkout.',
      )
    }
  },
  deliver: (branch, receipt) =>
    deliverCiFix(ciFixDeliveryConfig(branch), receipt, {
      onProgress: reportCiFixProgress,
    }),
  gates: () => runCiFixGateGroup(false),
  prepare: () => runCiFixGateGroup(true),
  repair: () =>
    runFix('fix', ['--all', '--no-ai'], { steps: buildCiFixRepairSteps }),
  resume: readResumableCiFix,
  snapshot: generatedArtifacts => readCiFixSnapshot({ generatedArtifacts }),
  async test() {
    const result = await spawn('pnpm', ['test', '--ci'], {
      cwd: REPO_ROOT,
      shell: isWin32(),
      stdio: 'inherit',
      throws: false,
    })
    return result.code
  },
}

async function deliverVerifiedCiFix(
  branch: string,
  receipt: CiFixReceipt,
  runner: CiFixRunner,
  save: (receipt: CiFixReceipt) => void,
): Promise<CiFixReceipt> {
  try {
    const delivery = await runner.deliver!(branch, receipt)
    const delivered = {
      ...receipt,
      changedFiles: delivery.changedFiles,
      delivered: true,
      remoteVerified: true,
      revision: delivery.revision,
      ...(delivery.runId ? { runId: delivery.runId } : {}),
    }
    save(delivered)
    return delivered
  } catch (error) {
    const deliveryFailed = {
      ...receipt,
      deliveryError: errorMessage(error),
      exitCode: 1,
    }
    save(deliveryFailed)
    return deliveryFailed
  }
}

async function preflightCiFixDelivery(
  config: {
    readonly branch?: string | undefined
    readonly deliver: boolean
  },
  diagnosticsPath: string,
  runner: CiFixRunner,
  save: (receipt: CiFixReceipt) => void,
): Promise<CiFixReceipt | undefined> {
  if (!config.deliver) {
    return undefined
  }
  try {
    await runner.assertClean()
    return undefined
  } catch (error) {
    const receipt: CiFixReceipt = {
      ...(config.branch ? { branch: config.branch } : {}),
      changedFiles: [],
      delivered: false,
      deliveryError: errorMessage(error),
      diagnosticsPath,
      exitCode: 1,
      phases: [],
      remoteVerified: false,
      repair: {
        domain: 'check',
        dryRun: false,
        exitCode: 1,
        files: [],
        planned: [],
        scope: 'all',
        steps: [],
      },
    }
    save(receipt)
    return receipt
  }
}

async function runLocalCiFix(runner: CiFixRunner): Promise<{
  readonly failed?: CiFixPhaseResult | undefined
  readonly phases: CiFixPhaseResult[]
  readonly repair: FixReceipt
  readonly snapshot?: CiFixSnapshot | undefined
}> {
  const phases: CiFixPhaseResult[] = []
  let priorSnapshot: CiFixSnapshot | undefined
  let repair: FixReceipt | undefined
  for (let attempt = 0; attempt < MAX_CI_FIX_ATTEMPTS; attempt += 1) {
    repair = await runner.repair()
    const repairPhase = {
      exitCode: repair.missingHandlers?.length ? 1 : repair.exitCode,
      id: attempt === 0 ? 'check-repair' : `check-repair:${attempt + 1}`,
    }
    phases.push(repairPhase)
    if (repairPhase.exitCode !== 0) {
      return { failed: repairPhase, phases, repair }
    }
    const prepared = (await runner.prepare?.()) ?? []
    phases.push(...prepared)
    const failedPreparation = prepared.find(phase => phase.exitCode !== 0)
    if (failedPreparation) {
      return { failed: failedPreparation, phases, repair }
    }
    const repairedSnapshot = await runner.snapshot(repair.generatedArtifacts)
    if (priorSnapshot?.id === repairedSnapshot.id) {
      const failed = { exitCode: 1, id: 'no-progress' }
      phases.push(failed)
      return { failed, phases, repair }
    }
    const gates = runner.gates
      ? await runner.gates()
      : [{ exitCode: await runner.test(), id: 'test' }]
    if (!areCiGateResultsValid(gates)) {
      const failed = { exitCode: 1, id: 'invalid-gate-result' }
      phases.push(failed)
      return { failed, phases, repair }
    }
    phases.push(...gates)
    const failedGate = gates.find(gate => gate.exitCode !== 0)
    if (!failedGate) {
      const snapshot = await runner.snapshot(repair.generatedArtifacts)
      if (snapshot.id !== repairedSnapshot.id) {
        const failed = { exitCode: 1, id: 'verified-tree' }
        phases.push(failed)
        return { failed, phases, repair }
      }
      return { phases, repair, snapshot }
    }
    priorSnapshot = repairedSnapshot
  }
  const failed = { exitCode: 1, id: 'attempt-limit' }
  phases.push(failed)
  return { failed, phases, repair: repair! }
}

function areCiGateResultsValid(gates: readonly CiFixPhaseResult[]): boolean {
  return (
    gates.length > 0 &&
    gates.every(
      gate =>
        typeof gate.id === 'string' &&
        gate.id.length > 0 &&
        Number.isInteger(gate.exitCode) &&
        gate.exitCode >= 0 &&
        gate.exitCode <= 255,
    )
  )
}

async function resumeCiFixDelivery(
  config: { readonly branch?: string | undefined; readonly deliver: boolean },
  diagnosticsPath: string,
  runner: CiFixRunner,
  save: (receipt: CiFixReceipt) => void,
): Promise<CiFixReceipt | undefined> {
  if (!config.deliver || !config.branch || !runner.resume) {
    return undefined
  }
  const pending = await runner.resume(config.branch, diagnosticsPath)
  return pending
    ? deliverVerifiedCiFix(config.branch, pending, runner, save)
    : undefined
}

export async function runCiFix(config: {
  readonly branch?: string | undefined
  readonly deliver: boolean
  readonly diagnosticsPath?: string | undefined
  readonly runner?: CiFixRunner | undefined
  readonly save?: ((receipt: CiFixReceipt) => void) | undefined
}): Promise<CiFixReceipt> {
  const runner = config.runner ?? defaultRunner
  const diagnosticsPath = config.diagnosticsPath ?? ciFixDiagnosticsPath()
  const save = config.save ?? saveCiFixReceipt
  const resumed = await resumeCiFixDelivery(
    config,
    diagnosticsPath,
    runner,
    save,
  )
  if (resumed) {
    return resumed
  }
  const blocked = await preflightCiFixDelivery(
    config,
    diagnosticsPath,
    runner,
    save,
  )
  if (blocked) {
    return blocked
  }
  const { failed, phases, repair, snapshot } = await runLocalCiFix(runner)
  const receipt: CiFixReceipt = {
    ...(config.branch ? { branch: config.branch } : {}),
    delivered: false,
    changedFiles: snapshot?.changedFiles ?? [],
    diagnosticsPath,
    exitCode: failed?.exitCode ?? 0,
    phases,
    remoteVerified: false,
    repair,
    ...(snapshot ? { verifiedSnapshot: snapshot.id } : {}),
  }
  save(receipt)
  if (receipt.exitCode === 0 && config.deliver) {
    return deliverVerifiedCiFix(config.branch!, receipt, runner, save)
  }
  return receipt
}

export async function main(
  options: { readonly argv?: readonly string[] | undefined } = {},
): Promise<ScriptResult> {
  const argv = options.argv ?? getScriptArgs()
  const values = parseCiFixArgs(argv)
  const receipt = await runCiFix(values)
  return {
    exitCode: receipt.exitCode,
    data: receipt,
    ...(receipt.exitCode === 0
      ? {}
      : {
          error: `CI fix failed. Where: ${receipt.phases.at(-1)?.id ?? 'repair'}. Saw: exit ${receipt.exitCode}; wanted: exit 0. Fix: inspect ${receipt.diagnosticsPath} and repair the failed phase.`,
        }),
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'repairs CI failures through bounded attempts, verifies CI gates, and optionally delivers the exact snapshot',
  help: `Usage: pnpm run ci:fix [--branch <name>] [--deliver]

Runs bounded repair attempts and the repository CI gate plan.
Delivery requires both --branch and --deliver.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  installChildTeardown()
  runMain(() => main(), SCRIPT_META)
}
