/**
 * @file Readiness stages and receipt-based npm approval. CI reserves release
 *   versions before staging.
 */

import { getScriptArgs } from '../../process/script-output.mts'
import process from 'node:process'

import { parseArgs } from 'node:util'
import { getScriptLogger } from '../../process/script-output.mts'

import { REPO_ROOT } from '../../paths.mts'
import { readDeclaredPublishChannels } from '../channels.mts'
import { runCapture } from '../../registry/shared.mts'
import {
  runCiGate,
  runCoverGate,
  runExportsGate,
  runFilesGate,
  runPreflight,
} from './gate-runners.mts'
import { runApproveStep, runReleaseStage } from './release-runners/promote.mts'
import { runBumpStage, runStagePublish } from './release-runners/staging.mts'
import {
  runVerifyStage,
  verifyAgainstRegistry,
} from './release-runners/verify.mts'
import { readPkg } from './deps.mts'
import { stagedShaFromReceipt } from './staged-commit.mts'
import {
  isReceiptCurrent,
  planRun,
  restampTreeReceipts,
  stageKeyKind,
} from './stages.mts'
import {
  loadState,
  newState,
  recordReceipt,
  resetState,
  saveState,
  statePath,
  withReleaseChecksums,
  withTargetVersion,
} from './state.mts'
import {
  renderAwaitingVersion,
  renderRunRecap,
  renderStatus,
} from './summary.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { RunnerDeps, StageOutcome } from './deps.mts'
import type { RunStageId, StageId } from './stages.mts'
import type { PipelineState } from './state.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()
const CI_TIMEOUT_MS = 900_000

const USAGE = `Usage: node .vowen/scripts/release/pipeline/run.mts [options]

  (no flags)             run/resume the readiness stages; stops at the bump
                         hard-stop until the USER names a version
  --version X.Y.Z        record the user-named version and resume through
                         the bump (CHANGELOG + bump commit)
  --dry-run              walk stages without mutations (registry reads OK)
  --status               print the receipt table (with per-stage wall time)
                         and exit
  --reset                discard pipeline state and exit
  This pipeline NEVER stages/publishes a package or cuts the GH release.
  Use pnpm run publish:npm to stage, approve the verified stage, verify the
  public tarball, and create the GitHub release.`

// Not an options bag: the.
// parsed CLI flag set, always passed as the required positional `cli` param.
// oxlint-disable-next-line vowen/no-required-in-options-bag -- not an options
export interface CliOptions {
  approve: boolean
  distTag: string
  dryRun: boolean
  // Internal staging runner selection.
  localPublish: boolean
  namedVersion: string | undefined
  // Publish pipeline --yes: approve every eligible staged entry without the
  // interactive multi-select, and let the registry challenge drive the browser
  // web-OTP. The explicit opt-in that makes --approve runnable off a terminal.
  yes: boolean
}

/**
 * Current HEAD sha (full).
 */
export async function headSha(
  options?:
    | {
        repoRoot?: string | undefined
      }
    | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const r = await runCapture(
    'git',
    ['rev-parse', 'HEAD'],
    opts.repoRoot ?? REPO_ROOT,
  )
  return r.stdout.trim()
}

function nowIso(): string {
  return new Date().toISOString()
}

/**
 * Write one stage outcome into state (+ disk) and log it.
 */
export function persistOutcome(
  state: PipelineState,
  stage: StageId,
  outcome: StageOutcome,
  config: {
    dryRun: boolean
    key: string
    ms?: number | undefined
  },
): PipelineState {
  const cfg = { __proto__: null, ...config } as typeof config
  const next = recordReceipt(state, stage, {
    at: nowIso(),
    detail: outcome.detail,
    dryRun: cfg.dryRun,
    headSha: outcome.headSha,
    key: cfg.key,
    ms: cfg.ms,
    // Evidence a later stage addresses by value, not by re-deriving it: the
    // npm stage id the verify stage matched, and the commit the staged bytes
    // were built from (see release/pipeline/staged-commit.mts).
    stageId: outcome.stageId,
    stagedSha: outcome.stagedSha,
    policyAlertCount: outcome.policyAlertCount,
    status: outcome.status,
  })
  saveState(statePath(REPO_ROOT), next)
  if (outcome.status === 'blocked' || outcome.status === 'failed') {
    logger.fail(`[${stage}] ${outcome.detail}`)
  } else {
    logger.success(`[${stage}] ${outcome.detail}`)
  }
  return next
}

/**
 * Dispatch one run stage to its runner.
 */
export async function runStage(
  stage: RunStageId,
  state: PipelineState,
  cli: CliOptions,
): Promise<StageOutcome> {
  const cwd = REPO_ROOT
  const { distTag, dryRun } = cli
  const targetVersion = state.targetVersion ?? ''
  switch (stage) {
    case 'preflight':
      return await runPreflight({ cwd, dryRun })
    case 'cover':
      return await runCoverGate({ cwd, dryRun })
    case 'exports':
      return await runExportsGate({ cwd, dryRun })
    case 'files':
      return await runFilesGate({ cwd, dryRun })
    case 'ci':
      return await runCiGate({
        ciTimeoutMs: CI_TIMEOUT_MS,
        cwd,
        dryRun,
      })
    case 'bump': {
      return await runBumpAndCi({ cwd, dryRun, targetVersion })
    }
    case 'release':
      // Never part of a planned run — only the post-approve continuation
      // reaches here (see runApproveMode). The runner itself re-checks the
      // approve receipt, so a miswired plan still refuses.
      return await runReleaseStage({
        approveReceipt: state.stages['approve'],
        stageId: state.stages['verify']?.stageId,
        cwd,
        dryRun,
        releaseChecksums: state.releaseChecksums,
        stagedSha: stagedShaFromReceipt(state.stages['stage-publish'], {
          targetVersion,
        }),
        targetVersion,
      })
    case 'stage-publish':
      return await runStagePublish({
        cwd,
        distTag,
        dryRun,
        local: cli.localPublish,
      })
    case 'verify':
      return await runVerifyStage({ cwd, dryRun, targetVersion })
    default:
      return { detail: `no runner for stage ${stage}`, status: 'failed' }
  }
}

async function runBumpAndCi(config: {
  cwd: string
  dryRun: boolean
  targetVersion: string
}): Promise<StageOutcome> {
  const bump = await runBumpStage(config)
  if (bump.status !== 'passed' || config.dryRun) {
    return bump
  }
  const finalCi = await runCiGate({
    ciTimeoutMs: CI_TIMEOUT_MS,
    cwd: config.cwd,
    dryRun: false,
  })
  return {
    detail: `${bump.detail}; ${finalCi.detail}`,
    headSha: finalCi.headSha,
    status: finalCi.status,
  }
}

/**
 * The main run/resume loop.
 */
export async function runPipeline(
  initialState: PipelineState,
  cli: CliOptions,
): Promise<void> {
  let state = initialState
  const pkg = readPkg(REPO_ROOT)
  let sha = await headSha()
  const plan = planRun(state, { headSha: sha })
  if (plan.satisfied.length) {
    logger.log(
      `Resuming: ${plan.satisfied.join(', ')} already satisfied by current receipts.`,
    )
  }
  const ran: StageId[] = []
  for (const stage of plan.toRun) {
    logger.log(`── stage: ${stage} ──`)
    // Wall-time the stage: the receipt records how long it took so the
    // --status table names the long poles of the release chain.
    const stageStartMs = Date.now()
    const outcome = await runStage(stage, state, cli)
    const ms = Date.now() - stageStartMs
    // The ci stage may commit fixes, moving HEAD; re-read and re-key the
    // earlier tree receipts, the committed content is what they verified.
    if (stage === 'ci') {
      const newSha = await headSha()
      if (newSha !== sha) {
        state = restampTreeReceipts(state, newSha)
        sha = newSha
      }
    }
    const key =
      stageKeyKind(stage) === 'tree' ? sha : (state.targetVersion ?? sha)
    state = persistOutcome(state, stage, outcome, {
      dryRun: cli.dryRun,
      key,
      ms,
    })
    ran.push(stage)
    if (outcome.status === 'blocked' || outcome.status === 'failed') {
      logger.fail(
        `Pipeline stopped at ${stage}. Fix the failure above and re-run — receipts resume the run here.`,
      )
      process.exitCode = 1
      return
    }
  }
  if (plan.awaitingVersion) {
    state = persistOutcome(
      state,
      'bump-stop',
      { detail: 'awaiting the user-named version', status: 'deferred' },
      { dryRun: cli.dryRun, key: sha },
    )
    logger.log('')
    logger.log(renderAwaitingVersion(state, { currentVersion: pkg.version }))
    return
  }
  logger.log('')
  logger.log(renderRunRecap(state, { ranStages: ran }))
}

export interface VerifyReceiptGateConfig {
  readonly cwd: string
  readonly deps: RunnerDeps | undefined
  readonly dryRun: boolean
  readonly persist: typeof persistOutcome
  readonly state: PipelineState
  readonly targetVersion: string
}

export type VerifyReceiptGate =
  | { readonly kind: 'current'; readonly state: PipelineState }
  | { readonly kind: 'refused' }

/**
 * The verify gate one link before the human approve. Staging is one-shot per
 * version, so verification must have PASSED for THIS target version before the
 * approve step is offered; a passed verify left over from a previous release
 * never licenses approving the next one.
 *
 * Missing receipts get ONE sanctioned recovery, the registry-truth reconcile:
 * when the target version is already live on the registry (the publish happened
 * but the receipts went missing or false-negative), the verify + approve
 * receipts are minted from registry truth — re-pack at the bump commit, compare
 * against the packument dist digests. Evidence, never a rubber stamp: divergent
 * bytes REFUSE, and a version that is not live keeps the hard refusal. Refusing
 * leaves the exit code to the caller. This gate never promotes and never
 * touches npm auth or an OTP.
 */
export async function ensureVerifyReceipt(
  config: VerifyReceiptGateConfig,
): Promise<VerifyReceiptGate> {
  const { cwd, deps, dryRun, persist, state, targetVersion } = config
  const verify = state.stages['verify']
  const verifyCurrent =
    verify?.status === 'passed' &&
    isReceiptCurrent(verify, {
      headSha: '',
      stage: 'verify',
      targetVersion: state.targetVersion,
    })
  if (verifyCurrent) {
    return { kind: 'current', state }
  }
  const saw = verify
    ? `verify ${verify.status}${verify.dryRun ? ' [dry-run]' : ''} keyed at ${verify.key}`
    : 'no verify receipt'
  logger.log(
    `No current verify receipt (${saw}) — probing registry truth for ${targetVersion || '<no target version>'}…`,
  )
  const truth = targetVersion
    ? await verifyAgainstRegistry({
        cwd,
        deps,
        targetVersion,
      })
    : undefined
  if (truth?.status === 'match') {
    logger.log('── registry-truth reconcile ──')
    let reconciled = withReleaseChecksums(state, truth.releaseChecksums)
    reconciled = persist(
      reconciled,
      'verify',
      {
        detail: `${truth.detail} [reconciled: version already live on the registry]`,
        releaseChecksums: truth.releaseChecksums,
        status: 'passed',
      },
      { dryRun, key: targetVersion },
    )
    reconciled = persist(
      reconciled,
      'approve',
      {
        detail:
          `registry truth: ${reconciled.packageName}@${targetVersion} is already public — ` +
          `the promote happened out of band; receipt minted from the registry read, not a new approve`,
        status: 'passed',
      },
      { dryRun, key: targetVersion },
    )
    return { kind: 'current', state: reconciled }
  }
  if (truth?.status === 'mismatch') {
    logger.fail(
      `Registry-truth reconcile REFUSED for ${targetVersion}.\n` +
        `  Where: ${truth.detail}\n` +
        `  Never mint verify/approve receipts over divergent or incomparable bytes.\n` +
        `  Fix: check out the exact bump commit for ${targetVersion} and re-run --approve.`,
    )
    return { kind: 'refused' }
  }
  logger.fail(
    `No passing verify receipt for ${targetVersion || '<no target version>'} - refusing to approve.\n` +
      `  Where: ${statePath(cwd)}\n` +
      `  Saw ${saw}; wanted a passed verify keyed at the target version` +
      `${truth ? ` (and ${truth.detail})` : ''}.\n` +
      `  Fix: run \`pnpm run publish:npm\` to stage and approve the verified package.`,
  )
  return { kind: 'refused' }
}

/**
 * Approve a verified target and record its npm approval result.
 */
export async function runApproveMode(
  state: PipelineState,
  cli: CliOptions,
  options?:
    | {
        persist?: typeof persistOutcome | undefined
        repoRoot?: string | undefined
        deps?: RunnerDeps | undefined
      }
    | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const persist = opts.persist ?? persistOutcome
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  let state_ = state
  const targetVersion = state_.targetVersion ?? ''
  const verifyGate = await ensureVerifyReceipt({
    cwd: repoRoot,
    deps: opts.deps,
    dryRun: cli.dryRun,
    persist,
    state: state_,
    targetVersion,
  })
  if (verifyGate.kind === 'refused') {
    process.exitCode = 1
    return
  }
  state_ = verifyGate.state
  const approveCurrent = isReceiptCurrent(state_.stages['approve'], {
    headSha: '',
    stage: 'approve',
    targetVersion: state_.targetVersion,
  })
  if (approveCurrent) {
    logger.log('approve already satisfied by a current receipt.')
  } else {
    logger.log('── stage: approve ──')
    const approveStartMs = Date.now()
    const outcome = await runApproveStep({
      cwd: repoRoot,
      dryRun: cli.dryRun,
      deps: opts.deps,
      yes: cli.yes,
    })
    state_ = persist(state_, 'approve', outcome, {
      dryRun: cli.dryRun,
      key: targetVersion,
      ms: Date.now() - approveStartMs,
    })
    if (outcome.status === 'failed') {
      process.exitCode = 1
      return
    }
  }
}

/**
 * The release target a committed prerelease version encodes, or undefined.
 *
 * `7.0.0-pre.0` in package.json is not a guess the pipeline is making - it is a
 * version a human wrote and committed, which is the same authority `--version`
 * carries and a more durable record of it. Requiring the flag anyway asked the
 * operator to retype something already in the tree, and stalled a release whose
 * number had been settled for days.
 *
 * Only a PRERELEASE qualifies. A plain `7.0.0` in package.json is the version
 * already shipped or already bumped, so reading it as a target would re-release
 * the current one.
 */
export function hintedTargetVersion(version: string): string | undefined {
  const match = /^(\d+\.\d+\.\d+)-[0-9A-Za-z.-]+$/.exec(version)
  return match?.[1]
}

function assertReadinessChannel(): void {
  if (readDeclaredPublishChannels(REPO_ROOT).includes('npm-registry')) {
    throw new Error(
      'npm release preparation belongs to CI.\n' +
        'Where: release/pipeline/run.mts.\n' +
        'Saw an npm channel; wanted the workflow that reserves and stages one version.\n' +
        'Fix: run `pnpm run publish:npm` (or add `--dry-run` to preview).',
    )
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      'dry-run': { default: false, type: 'boolean' },
      reset: { default: false, type: 'boolean' },
      status: { default: false, type: 'boolean' },
      version: { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })
  const file = statePath(REPO_ROOT)
  if (values['reset']) {
    resetState(file)
    logger.success(`Pipeline state cleared (${file}).`)
    return
  }
  const cli: CliOptions = {
    // Release never approves or stages a registry publish — those live in the
    // publish pipeline. The shared CliOptions carries the fields regardless.
    approve: false,
    distTag: 'latest',
    dryRun: !!values['dry-run'],
    localPublish: false,
    namedVersion:
      typeof values['version'] === 'string' ? values['version'] : undefined,
    // The release pipeline never promotes — runApproveStep is unreachable
    // here; the field exists to satisfy the shared CliOptions shape.
    yes: false,
  }
  const pkg = readPkg(REPO_ROOT)
  let state = loadState(file)
  if (state && state.packageName !== pkg.name) {
    logger.warn(
      `State file is for ${state.packageName}, not ${pkg.name} — starting fresh.`,
    )
    state = undefined
  }
  state ??= newState(pkg.name, nowIso())
  if (values['status']) {
    logger.log(renderStatus(state))
    return
  }
  assertReadinessChannel()
  // A committed prerelease IS the naming, so the hard stop stands down.
  const hinted = hintedTargetVersion(pkg.version)
  const namedVersion = cli.namedVersion ?? hinted
  if (namedVersion !== undefined) {
    // The version comes from the USER — the pipeline only checks the shape
    // here. bump.mts owns the real landing validation (ahead of the released
    // base, no major smuggling) when the bump stage forwards the named
    // version via `--release-as X.Y.Z`.
    if (!/^\d+\.\d+\.\d+$/.test(namedVersion)) {
      logger.fail(
        `--version must be a plain X.Y.Z semver (saw "${namedVersion}"). ` +
          `Prerelease/build suffixes are not releasable targets here.`,
      )
      process.exitCode = 1
      return
    }
    if (
      state.targetVersion !== undefined &&
      state.targetVersion !== namedVersion
    ) {
      logger.warn(
        `Target version renamed: ${state.targetVersion} → ${namedVersion}.`,
      )
    }
    state = withTargetVersion(state, namedVersion)
    state = recordReceipt(state, 'bump-stop', {
      at: nowIso(),
      detail:
        cli.namedVersion !== undefined
          ? `version ${namedVersion} named by the user`
          : `version ${namedVersion} taken from the committed ${pkg.version} hint`,
      dryRun: false,
      // The RESOLVED version, so a hint-driven run keys its receipt the same
      // way a flag-driven one does; the flag alone is undefined here.
      key: namedVersion,
      status: 'passed',
    })
    saveState(file, state)
  }
  await runPipeline(state, cli)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the resumable release-readiness chain through the bump commit (never stages, publishes, or cuts the release)',
  help: USAGE,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
