import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { isCascadeMirrorPath } from '../fs/cascade-mirror-scope.mts'
import {
  getModifiedFiles,
  getRangeFiles,
  getStagedFiles,
} from '../lint/format-scope.mts'
import {
  resolveExplicitFiles,
  resolveRangeSpecs,
  resolveScopeMode,
} from '../lint/scope-flags.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  acquireFixerLock,
  describeHolder,
  fixerLockPath,
} from '../process/fixer-lock.mts'
import { getScriptLogger, scriptStdio } from '../process/script-output.mts'
import { withSfwChildEnv } from '../process/sfw-ca-env.mts'
import { getUntrackedFiles } from '../test-runner/git-files.mts'
import {
  orderFixSteps,
  parseFixContext,
  shouldSkipCleanScope,
} from './plan.mts'
import {
  collectRepoFixMissingHandlers,
  loadRepoFixPreview,
  loadRepoFixSteps,
  repoFixEntry,
} from './repo.mts'
import { changedOwnedFixFile, prepareBaseFixWrites } from './ownership.mts'
import { completedFixContext } from './execution-state.mts'
import { prepareFixStepExecution } from './prepared-step.mts'
import { buildFixSteps } from './steps.mts'
import type { FixerLockResult } from '../process/fixer-lock.mts'
import type { ScriptResult } from '../process/script-result.mts'
import type {
  FixCommand,
  FixContext,
  FixDomain,
  FixMissingHandler,
  FixReceipt,
  FixStep,
  FixStepResult,
} from './plan.mts'
const logger = getScriptLogger()

export interface FixRunnerOptions {
  readonly root?: string | undefined
  readonly files?: readonly string[] | undefined
  readonly run?:
    | ((command: FixCommand, context: FixContext) => Promise<number>)
    | undefined
  readonly acquire?: (() => FixerLockResult) | undefined
  readonly repoSteps?: ((context: FixContext) => Promise<FixStep[]>) | undefined
  readonly steps?: ((context: FixContext) => FixStep[]) | undefined
  readonly save?:
    | ((receipt: FixReceipt, context: FixContext) => void)
    | undefined
}
export function fixExitCode(error: unknown): number {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'number' &&
    Number.isInteger(error.code) &&
    error.code > 0 &&
    error.code <= 255
  ) {
    return error.code
  }
  return 1
}

async function runFixCommand(
  command: FixCommand,
  context: FixContext,
): Promise<number> {
  const result = await withSfwChildEnv(env =>
    spawn(
      command.command === 'node' ? process.execPath : command.command,
      [...command.args],
      {
        cwd: context.root,
        env,
        shell: isWin32() && command.command === 'pnpm',
        stdio: scriptStdio('inherit'),
        throws: false,
      },
    ),
  )
  return typeof result.code === 'number' ? result.code : 1
}

export function fixReceiptPath(root: string, domain: FixDomain): string {
  return path.join(root, '.cache', 'keel', 'fix', `${domain}.json`)
}

function saveFixReceipt(receipt: FixReceipt, context: FixContext): void {
  const file = fixReceiptPath(context.root, context.domain)
  mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(receipt)}\n`, { mode: 0o600 })
  renameSync(temporary, file)
}

async function executeFixStep(
  context: FixContext,
  step: FixStep,
  run: NonNullable<FixRunnerOptions['run']>,
): Promise<{ exitCode: number; infrastructureFailure: boolean }> {
  if (step.missingHandler) {
    return { exitCode: 1, infrastructureFailure: false }
  }
  try {
    const exitCode = step.command
      ? await run(step.command, context)
      : await step.run!(context)
    if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) {
      throw new Error(`Invalid exit status for ${step.id}`)
    }
    return { exitCode, infrastructureFailure: false }
  } catch (error) {
    logger.fail(
      `Repair execution failed. Where: ${step.id}. Saw: ${errorMessage(error)}; wanted a completed phase. Fix: resolve the phase failure and retry.`,
    )
    return { exitCode: fixExitCode(error), infrastructureFailure: true }
  }
}

function findFixFailure(
  ordered: readonly FixStep[],
  results: readonly FixStepResult[],
): FixStepResult | undefined {
  const recovered = new Set<string>()
  for (const step of ordered) {
    if (
      step.phase === 'verify' &&
      results.some(result => result.id === step.id && result.exitCode === 0)
    ) {
      for (const id of step.verifies ?? []) {
        recovered.add(id)
      }
    }
  }
  return (
    results.find(
      result => result.phase === 'verify' && result.exitCode !== 0,
    ) ??
    results.find(result => result.exitCode !== 0 && !recovered.has(result.id))
  )
}

export async function executeFixSteps(
  context: FixContext,
  phases: readonly FixStep[],
  options: { readonly run?: FixRunnerOptions['run'] | undefined } = {},
): Promise<FixReceipt> {
  const opts = { __proto__: null, ...options }
  const run = opts.run ?? runFixCommand
  const ordered = orderFixSteps(phases)
  const results: FixStepResult[] = []
  const failures = new Set<string>()
  const missingHandlers: FixMissingHandler[] = []
  const generatedArtifacts: string[] = []
  const dirtyBefore = new Set([
    ...getModifiedFiles({ cwd: context.root }),
    ...getUntrackedFiles({ cwd: context.root }),
  ])
  const ownedFiles = new Set(context.ownedFiles)
  const ownedFileHashes = new Map(Object.entries(context.ownedFileHashes ?? {}))
  let activeContext = context
  let infrastructureFailure = 0
  for (const step of ordered) {
    const changedFile = changedOwnedFixFile(activeContext)
    if (changedFile) {
      logger.fail(
        `Repair ownership changed. Where: ${changedFile}. Saw different file bytes; wanted the successful repair output. Fix: rerun the repair without concurrent edits.`,
      )
      const result = { exitCode: 1, infrastructureFailure: true }
      recordFixStepResult(
        step,
        result.exitCode,
        results,
        failures,
        missingHandlers,
      )
      infrastructureFailure = result.exitCode
      break
    }
    const blockedBy = blockingFixDependency(step, failures)
    if (blockedBy) {
      results.push(skippedFixStep(step, blockedBy))
      continue
    }
    const execution = await prepareFixStepExecution({
      context: activeContext,
      dirty: dirtyBefore,
      errorExitCode: fixExitCode,
      execute: (nextContext, nextStep) =>
        executeFixStep(nextContext, nextStep, run),
      fail: message => logger.fail(message),
      step,
    })
    activeContext = completedFixContext(
      activeContext,
      execution.before,
      generatedArtifacts,
      ownedFiles,
      ownedFileHashes,
      execution.result.exitCode,
      execution.step,
    )
    recordFixStepResult(
      execution.step,
      execution.result.exitCode,
      results,
      failures,
      missingHandlers,
    )
    if (shouldStopFixSteps(execution.step, execution.result)) {
      infrastructureFailure = infrastructureFixExitCode(execution.result)
      break
    }
  }
  const failure = findFixFailure(ordered, results)
  const exitCode = infrastructureFailure || failure?.exitCode || 0
  if (exitCode !== 0 && !infrastructureFailure) {
    reportFixFailure(context, exitCode, failure)
  }
  return {
    domain: context.domain,
    scope: context.scope,
    files: context.files,
    dryRun: false,
    exitCode,
    steps: results,
    planned: ordered.map(step => step.id),
    ...(missingHandlers.length ? { missingHandlers } : {}),
    ...(generatedArtifacts.length ? { generatedArtifacts } : {}),
  }
}

function blockingFixDependency(
  step: FixStep,
  failures: ReadonlySet<string>,
): string | undefined {
  return (step.dependsOn ?? []).find(id => failures.has(id))
}

function skippedFixStep(step: FixStep, blockedBy: string): FixStepResult {
  return {
    blockedBy,
    exitCode: 0,
    id: step.id,
    phase: step.phase,
    skipped: true,
  }
}

function recordFixStepResult(
  step: FixStep,
  exitCode: number,
  results: FixStepResult[],
  failures: Set<string>,
  missingHandlers: FixMissingHandler[],
): void {
  results.push({ id: step.id, phase: step.phase, exitCode })
  if (exitCode !== 0) {
    failures.add(step.id)
  }
  if (step.missingHandler) {
    missingHandlers.push(step.missingHandler)
  }
}

function shouldAbortFixSteps(step: FixStep, exitCode: number): boolean {
  return exitCode === 75 || (step.phase === 'build' && exitCode !== 0)
}

function infrastructureFixExitCode(
  result: Readonly<{ infrastructureFailure: boolean; exitCode: number }>,
): number {
  return result.infrastructureFailure ? result.exitCode : 0
}

function shouldStopFixSteps(
  step: FixStep,
  result: Readonly<{ infrastructureFailure: boolean; exitCode: number }>,
): boolean {
  return (
    result.infrastructureFailure || shouldAbortFixSteps(step, result.exitCode)
  )
}

function reportFixFailure(
  context: FixContext,
  exitCode: number,
  failure: FixStepResult | undefined,
): void {
  logger.fail(
    `Repair verification failed. Where: ${failure?.id ?? context.domain}. Saw exit ${exitCode}; wanted exit 0. Fix: resolve the reported failure and rerun ${context.domain === 'fix' ? 'fix' : `${context.domain}:fix`}.`,
  )
}

function discoverFixFiles(
  preliminary: FixContext,
  config: FixRunnerOptions,
): readonly string[] {
  const cfg = { __proto__: null, ...config }
  if (cfg.files) {
    return cfg.files
  }
  if (preliminary.all || resolveExplicitFiles(preliminary.args).length) {
    return []
  }
  const ranges = resolveRangeSpecs(preliminary.args)
  if (ranges.length) {
    return ranges.flatMap(range =>
      getRangeFiles(range, { cwd: preliminary.root }),
    )
  }
  return resolveScopeMode(preliminary.args) === 'staged'
    ? getStagedFiles({ cwd: preliminary.root })
    : getModifiedFiles({ cwd: preliminary.root })
}

function fixScopeIsEmpty(context: FixContext): boolean {
  return (
    !context.lane &&
    shouldSkipCleanScope(
      context.repoOnly ? [...context.args, '--repo'] : context.args,
      context.files,
    )
  )
}

export async function runFix(
  domain: FixDomain,
  argv: readonly string[],
  options: FixRunnerOptions = {},
): Promise<FixReceipt> {
  const opts = { __proto__: null, ...options }
  const root = opts.root ?? REPO_ROOT
  const discovered = discoverFixFiles(parseFixContext(domain, argv, root), opts)
  const context = parseFixContext(domain, argv, root, {
    discovered: discovered.filter(file => !isCascadeMirrorPath(file)),
  })
  const empty = fixScopeIsEmpty(context)
  const initialBase = empty ? [] : (opts.steps ?? buildFixSteps)(context)
  const base = await prepareBaseFixWrites(context, initialBase)
  const entry = repoFixEntry(root)
  if (context.dryRun) {
    return dryRunFixReceipt(context, base, entry)
  }
  if (empty) {
    return {
      domain,
      scope: context.scope,
      files: context.files,
      dryRun: false,
      exitCode: 0,
      steps: [],
      planned: [],
    }
  }
  const lock = opts.acquire
    ? opts.acquire()
    : acquireFixerLock(
        fixerLockPath(root),
        `scripts/vowen/${domain === 'fix' ? 'fix.mts' : `${domain}/fix.mts`}`,
      )
  if (!lock.acquired) {
    logger.fail(
      `Repair lock unavailable. Where: ${root}. Saw ${describeHolder(lock.holder)}; wanted exclusive access. Fix: retry when that repair finishes.`,
    )
    return {
      domain,
      scope: context.scope,
      files: context.files,
      dryRun: false,
      exitCode: 75,
      steps: [],
      planned: base.map(step => step.id),
    }
  }
  process.once('exit', lock.release)
  try {
    const repository =
      domain === 'check' || domain === 'fix'
        ? await (opts.repoSteps ?? loadRepoFixSteps)(context)
        : []
    const receipt = await executeFixSteps(context, [...base, ...repository], {
      run: opts.run,
    })
    const verified = opts.repoSteps
      ? receipt
      : await verifyFixReceipt(context, receipt)
    ;(opts.save ?? saveFixReceipt)(verified, context)
    return verified
  } finally {
    process.removeListener('exit', lock.release)
    lock.release()
  }
}

async function verifyFixReceipt(
  context: FixContext,
  receipt: FixReceipt,
): Promise<FixReceipt> {
  if (context.domain !== 'check' && context.domain !== 'fix') {
    return receipt
  }
  const missingHandlers = await collectRepoFixMissingHandlers(context)
  return missingHandlers.length
    ? { ...receipt, exitCode: receipt.exitCode || 1, missingHandlers }
    : receipt
}

async function dryRunFixReceipt(
  context: FixContext,
  base: readonly FixStep[],
  entry: string,
): Promise<FixReceipt> {
  if (fixScopeIsEmpty(context)) {
    return {
      domain: context.domain,
      scope: context.scope,
      files: context.files,
      dryRun: true,
      exitCode: 0,
      steps: [],
      planned: [],
    }
  }
  const preview =
    context.domain === 'check' || context.domain === 'fix'
      ? await loadRepoFixPreview(context)
      : []
  return {
    domain: context.domain,
    scope: context.scope,
    files: context.files,
    dryRun: true,
    exitCode: 0,
    ...(preview.some(step => step.outputs?.length)
      ? { generatedArtifacts: preview.flatMap(step => step.outputs ?? []) }
      : {}),
    steps: [],
    planned: orderFixSteps([...base, ...preview]).map(step => step.id),
    repoExtension: existsSync(entry) ? entry : undefined,
  }
}

export async function runDomainFix(
  domain: FixDomain,
  args: readonly string[],
): Promise<ScriptResult> {
  const receipt = await runFix(domain, args)
  return { exitCode: receipt.exitCode, data: receipt }
}
