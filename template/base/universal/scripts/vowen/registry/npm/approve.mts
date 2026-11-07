/**
 * @file `--approve` mode: list the user's staged packages, run the pre-approve
 *   integrity gate over every eligible entry FIRST (staging is one-shot per
 *   version, so verification must complete successfully before the human
 *   approve step is even offered), then select the verified repo-local entries
 *   and batch-approve through npm's browser 2FA. The registry challenge opens
 *   npmjs.com in the existing browser session for attended approval.
 */

import process from 'node:process'

import { checkbox } from '@fleet/lib-stable/stdio/prompts'

import { logger, rootPath } from '../shared.mts'
import type { runInheritTty } from '../shared.mts'
import { fetchVersionTrustInfo, isAlreadyPublished } from './registry.mts'
import type { StageListEntry } from './shared.mts'
import {
  listStagedPackages,
  npmScratchCwd,
  readPackageJson,
} from './shared.mts'
import { ensureNpmIdentity } from './auth-identity.mts'
import { resolveNpmPublishContext } from './publish-context.mts'
import type { NpmPublishContext } from './publish-context.mts'
import { runNativeNpmOperation } from './settings/trust.mts'
import { resolveNpmStageCommand } from './stage-command.mts'
import type { NpmStageCommand } from './stage-command.mts'
import { NpmPublishRetryError } from '../../npm/publish/retry.mts'
import { defaultDownloadStagedTarball, verifyStagedEntry } from './staged.mts'
import { verifyStagedPlatformEntry } from './staged-workspace.mts'
import { hasMachineBuiltPayload } from './workspace-plan.mts'
import {
  findWorkspacePackageByName,
  resolveNpmWorkspaceLayout,
} from './workspace.mts'
import type { NpmWorkspaceLayout } from './workspace.mts'
import {
  authorizeNpmReleaseApproval,
  npmReleaseSourceSha,
} from '../../release/record/npm.mts'

export interface ApproveChoice {
  checked: boolean
  name: string
  value: string
}

export interface NpmReleaseSourceBinding {
  publishRunId: number
  sourceSha: string
}

/**
 * Build approval choices from this release's verified staged entries.
 */
export function buildApproveChoices(
  eligible: readonly StageListEntry[],
): ApproveChoice[] {
  return eligible.map(e => ({
    __proto__: null,
    checked: true,
    name: `${e.name}@${e.version}`,
    value: e.stageId!,
  }))
}

/**
 * `--approve` mode: list the user's staged packages, multi-select, batch
 * approve through attended browser 2FA. Staged entries already public are
 * filtered out; an empty selection is a no-op.
 */
export interface ApproveConfig {
  dryRun: boolean
  // CLI-first approve: the operator's one-time code (or NPM_CONFIG_OTP) lets
  // `pnpm/npm stage approve` run headlessly. Undefined keeps the TTY
  // browser-2FA challenge as the fallback.
  otp?: string | undefined
  publishContext?: NpmPublishContext | undefined
  expectedStage?:
    | {
        stageId: string
        name: string
        version: string
        shasum?: string | undefined
      }
    | undefined
  sourceBinding?: NpmReleaseSourceBinding | undefined
  yes: boolean
  // ── Injected collaborators, dependency injection. Every field
  // defaults to the real import below, so omitting them leaves prod behavior
  // unchanged; tests pass fakes to drive each decision path without spawning
  // npm/pnpm/git/gh, prompting a TTY, or touching the registry. Typed as
  // `typeof <realFn>` so a signature drift on the collaborator is a compile
  // error here. ──
  checkbox?: typeof checkbox | undefined
  downloadStagedTarball?: typeof defaultDownloadStagedTarball | undefined
  ensureIdentity?: typeof ensureNpmIdentity | undefined
  fetchVersionTrust?: typeof fetchVersionTrustInfo | undefined
  isPublished?: typeof isAlreadyPublished | undefined
  listStaged?: typeof listStagedPackages | undefined
  readPkg?: typeof readPackageJson | undefined
  resolveLayout?: typeof resolveNpmWorkspaceLayout | undefined
  resolveStageCommand?: typeof resolveNpmStageCommand | undefined
  runInheritTty?: typeof runInheritTty | undefined
  authorizeRelease?: typeof authorizeNpmReleaseApproval | undefined
  verifyEntry?: typeof verifyStagedEntry | undefined
  verifyPlatformEntry?: typeof verifyStagedPlatformEntry | undefined
}

export interface NpmApproveRequest {
  expectedStage: {
    stageId: string
    name: string
    version: string
    shasum: string
  }
  sourceBinding?: NpmReleaseSourceBinding | undefined
  dryRun?: boolean | undefined
  otp?: string | undefined
  dependencies?: Partial<ApproveConfig> | undefined
}

export interface NpmApproveResult {
  status: 'approved' | 'already-published' | 'dry-run' | 'refused'
  stage: { stageId: string; name: string; version: string }
  registry?: { integrity?: string | undefined; published: boolean } | undefined
}

/**
 * The read/select half of the injected collaborators, every field resolved to
 * its real implementation. Held apart from the gate half so each resolver stays
 * a flat list of defaults rather than one wall of fallbacks.
 */
interface ApproveStageCollaborators {
  ensureIdentity: typeof ensureNpmIdentity
  fetchVersionTrust: typeof fetchVersionTrustInfo
  isPublished: typeof isAlreadyPublished
  listStaged: typeof listStagedPackages
  promptCheckbox: typeof checkbox
  readPkg: typeof readPackageJson
  resolveLayout: typeof resolveNpmWorkspaceLayout
  verifyEntry: typeof verifyStagedEntry
  verifyPlatformEntry: typeof verifyStagedPlatformEntry
}

/**
 * The approval collaborators.
 */
interface ApproveGateCollaborators {
  resolveStageCommand: typeof resolveNpmStageCommand
  runTty: typeof runInheritTty
}

async function runNativeStageApproval(
  command: string,
  args: readonly string[],
  cwd: string,
  publishContext: NpmPublishContext,
): Promise<number> {
  const result = await runNativeNpmOperation(command, args, cwd, {
    publishContext,
  })
  const code =
    /\b(?:npm (?:error )?code\s+|ERR_PNPM_)(EOTP|ENEEDAUTH|E401|AUTH_REQUIRED|OTP_REQUIRED)\b/iu.exec(
      result.output,
    )?.[1]
  if (result.code !== 0 && code) {
    throw new NpmPublishRetryError('NPM_AUTH_REQUIRED', { retryable: false })
  }
  return result.code
}

function resolveApproveStageCollaborators(
  config: ApproveConfig,
): ApproveStageCollaborators {
  return {
    ensureIdentity: config.ensureIdentity ?? ensureNpmIdentity,
    fetchVersionTrust: config.fetchVersionTrust ?? fetchVersionTrustInfo,
    isPublished: config.isPublished ?? isAlreadyPublished,
    listStaged: config.listStaged ?? listStagedPackages,
    promptCheckbox: config.checkbox ?? checkbox,
    readPkg: config.readPkg ?? readPackageJson,
    resolveLayout: config.resolveLayout ?? resolveNpmWorkspaceLayout,
    verifyEntry: config.verifyEntry ?? verifyStagedEntry,
    verifyPlatformEntry:
      config.verifyPlatformEntry ?? verifyStagedPlatformEntry,
  }
}

function resolveApproveGateCollaborators(
  config: ApproveConfig,
  publishContext: NpmPublishContext,
): ApproveGateCollaborators {
  return {
    resolveStageCommand: config.resolveStageCommand ?? resolveNpmStageCommand,
    runTty:
      config.runInheritTty ??
      ((command, args, cwd) =>
        runNativeStageApproval(command, args, cwd, publishContext)),
  }
}

/**
 * Split the account-scoped stage list into THIS repo's entries and the rest.
 * The stage list is account-scoped, so entries this account staged from other
 * repos show up here; each one is reported and dropped, because the verify gate
 * can only ever pack this checkout's packages.
 */
function selectRepoStagedEntries(
  staged: readonly StageListEntry[],
  config: {
    layout: NpmWorkspaceLayout
    readPkg: typeof readPackageJson
  },
): { localLabel: string; ours: StageListEntry[] } {
  const { layout, readPkg } = config
  const localNames =
    layout.kind === 'multi'
      ? new Set(layout.packages.map(pkg => pkg.name))
      : new Set([readPkg().name])
  const localLabel = [...localNames].toSorted().join(', ')
  const ours: StageListEntry[] = []
  for (let i = 0, { length } = staged; i < length; i += 1) {
    const entry = staged[i]!
    if (entry.name && localNames.has(entry.name)) {
      ours.push(entry)
    } else {
      logger.log(
        `Skipping ${entry.name}@${entry.version} — staged by this account but ` +
          `not this repo's package (${localLabel}). Run --approve from its own repo.`,
      )
    }
  }
  return { localLabel, ours }
}

/**
 * Drop staged entries whose version is already public. A stage upload approved
 * earlier can linger in the stage list, and re-offering it would read as work
 * left to do.
 */
async function selectUnpublishedStagedEntries(
  entries: readonly StageListEntry[],
  isPublished: typeof isAlreadyPublished,
): Promise<StageListEntry[]> {
  const eligible: StageListEntry[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    // eslint-disable-next-line no-await-in-loop
    if (
      entry.name &&
      entry.version &&
      !(await isPublished(entry.name, entry.version))
    ) {
      eligible.push(entry)
    }
  }
  return eligible
}

/**
 * Run the pre-approve integrity gate over every eligible entry and keep the
 * ones that passed. Generated PLATFORM packages verify structurally on the
 * staged bytes (their CI-built payload has no local twin to byte-compare);
 * everything else keeps the local-pack byte-compare gate.
 */
async function verifyStagedEntriesForApprove(
  eligible: readonly StageListEntry[],
  config: {
    downloadStagedTarball: typeof defaultDownloadStagedTarball
    layout: NpmWorkspaceLayout
    verifyEntry: typeof verifyStagedEntry
    verifyPlatformEntry: typeof verifyStagedPlatformEntry
  },
): Promise<StageListEntry[]> {
  const { downloadStagedTarball, layout, verifyEntry, verifyPlatformEntry } =
    config
  const verifiedEntries: StageListEntry[] = []
  for (let i = 0, { length } = eligible; i < length; i += 1) {
    const entry = eligible[i]!
    const member = entry.name
      ? findWorkspacePackageByName(layout, entry.name)
      : undefined
    // eslint-disable-next-line no-await-in-loop
    const verified =
      member && (member.platform || hasMachineBuiltPayload(member.manifest))
        ? await verifyPlatformEntry(entry, member, {
            downloadStagedTarball,
          })
        : await verifyEntry(entry, { downloadStagedTarball })
    if (verified) {
      verifiedEntries.push(entry)
    }
  }
  return verifiedEntries
}

function hasExpectedStage(
  staged: readonly StageListEntry[],
  expectedStage: ApproveConfig['expectedStage'],
): boolean {
  if (!expectedStage) {
    return true
  }
  const matches = staged.filter(
    entry => entry.stageId === expectedStage.stageId,
  )
  const match = matches.length === 1 ? matches[0] : undefined
  return (
    match?.name === expectedStage.name &&
    match.version === expectedStage.version &&
    (expectedStage.shasum === undefined ||
      match.shasum === expectedStage.shasum)
  )
}

/**
 * Everything between "what is staged" and "what may be offered": this repo's
 * entries, minus the already-public ones, minus whatever failed the pre-approve
 * verify. Returns undefined when the run has nothing to offer — the reason is
 * already logged and `process.exitCode` already set where the outcome is a
 * failure rather than a no-op.
 *
 * Staging is one-shot per version (a staged-then-published version can never
 * re-stage), so verification completes BEFORE the approve step is offered: a
 * divergent or unverifiable artifact never reaches the multi-select, the 2FA
 * prompt, or `npm stage approve`.
 */
async function collectVerifiedApproveEntries(config: {
  downloadStagedTarball: typeof defaultDownloadStagedTarball
  expectedStage?: ApproveConfig['expectedStage'] | undefined
  layout: NpmWorkspaceLayout
  stage: ApproveStageCollaborators
}): Promise<StageListEntry[] | undefined> {
  const { downloadStagedTarball, layout, stage } = config
  const staged = await stage.listStaged()
  if (config.expectedStage && !hasExpectedStage(staged, config.expectedStage)) {
    const expectedStage = config.expectedStage
    logger.fail(
      `Expected npm stage ${expectedStage.stageId} to identify ${expectedStage.name}@${expectedStage.version} exactly once.`,
    )
    process.exitCode = 1
    return undefined
  }
  if (staged.length === 0) {
    logger.log('No packages currently staged.')
    return undefined
  }
  const { localLabel, ours } = selectRepoStagedEntries(staged, {
    layout,
    readPkg: stage.readPkg,
  })
  const expectedStage = config.expectedStage
  const scopedOurs = expectedStage
    ? ours.filter(entry => entry.stageId === expectedStage.stageId)
    : ours
  if (scopedOurs.length === 0) {
    logger.log(`No staged entries for ${localLabel}; nothing to approve here.`)
    return undefined
  }
  const eligible = await selectUnpublishedStagedEntries(
    scopedOurs,
    stage.isPublished,
  )
  if (eligible.length === 0) {
    logger.log('All staged entries are already published; nothing to approve.')
    return undefined
  }
  const verifiedEntries = await verifyStagedEntriesForApprove(eligible, {
    downloadStagedTarball,
    layout,
    verifyEntry: stage.verifyEntry,
    verifyPlatformEntry: stage.verifyPlatformEntry,
  })
  if (verifiedEntries.length === 0) {
    logger.fail(
      'No staged package passed pre-approve verification; nothing offered for approve.',
    )
    process.exitCode = 1
    return undefined
  }
  if (verifiedEntries.length < eligible.length) {
    logger.fail(
      `${eligible.length - verifiedEntries.length}/${eligible.length} failed pre-approve verify; ` +
        `refusing the whole batch. Reject the failed stage (node scripts/vowen/npm/auth/run.mts stage reject <id>).`,
    )
    process.exitCode = 1
    return undefined
  }
  return verifiedEntries
}

/**
 * The stage ids to approve: every row under `assume-yes` (agent / scripted
 * runs, no TTY), the operator's checkbox picks otherwise. The rows still print
 * under `assume-yes` so the prior-provenance annotations stay visible.
 */
async function selectApproveTargets(config: {
  choices: readonly ApproveChoice[]
  promptCheckbox: typeof checkbox
  promptMode: 'assume-yes' | 'interactive'
}): Promise<string[]> {
  const { choices, promptCheckbox, promptMode } = config
  if (promptMode === 'interactive') {
    const picked = (await promptCheckbox({
      message: 'Select staged packages to approve:',
      choices: [...choices],
    })) as string[] | undefined
    return picked ?? []
  }
  logger.log('Approving all eligible repo-local staged packages:')
  for (let i = 0, { length } = choices; i < length; i += 1) {
    logger.log(`  ${choices[i]!.name}`)
  }
  return choices.map(choice => choice.value)
}

/**
 * Print what a `--dry-run` would have approved, one row per selected stage id.
 */
function logPlannedApprovals(
  selected: readonly string[],
  verifiedEntries: readonly StageListEntry[],
): void {
  logger.log('[dry-run] would approve:')
  for (let i = 0, { length } = selected; i < length; i += 1) {
    const stageId = selected[i]!
    const entry = verifiedEntries.find(e => e.stageId === stageId)
    logger.log(`  ${entry?.name}@${entry?.version} (id: ${stageId})`)
  }
  logger.success(
    'Dry-run complete. Re-run without --dry-run for browser approval and promotion.',
  )
}

/**
 * Promote each gated stage id through `npm stage approve`, TTY-wrapped: the
 * registry's web-OTP challenge refuses non-interactive stdio instead of
 * opening the browser. Reports the approval and failure counts.
 */
async function approveGatedSelection(
  gated: readonly string[],
  config: {
    entries: readonly StageListEntry[]
    fetchVersionTrust: typeof fetchVersionTrustInfo
    listStaged: typeof listStagedPackages
    otp?: string | undefined
    resolveStageCommand: typeof resolveNpmStageCommand
    runTty: typeof runInheritTty
    authorizeRelease: typeof authorizeNpmReleaseApproval
    sourceSha?: string | undefined
  },
): Promise<{
  approved: number
  failed: number
}> {
  const {
    entries,
    fetchVersionTrust,
    listStaged,
    otp,
    resolveStageCommand,
    runTty,
  } = config
  let approved = 0
  let failed = 0
  const results = new Map<string, number>()
  for (let i = 0, { length } = gated; i < length; i += 1) {
    const stageId = gated[i]!
    const entry = entries.find(candidate => candidate.stageId === stageId)
    await authorizeGatedNpmRelease(entry, stageId, config)
    const stageCommand = resolveStageCommand()
    const args = stageApproveArguments(stageCommand, stageId, otp)
    // eslint-disable-next-line no-await-in-loop
    const code = await runTty(stageCommand.command, args, npmScratchCwd())
    results.set(stageId, code)
  }
  const remaining = new Set(
    (await listStaged()).flatMap(entry =>
      entry.stageId ? [entry.stageId] : [],
    ),
  )
  const unverifiedSuccess = [...results].flatMap(([stageId, code]) =>
    code === 0 && remaining.has(stageId) ? [stageId] : [],
  )
  if (unverifiedSuccess.length) {
    logger.fail(
      `Approval reported success but ${unverifiedSuccess.length} stage(s) remain pending: ${unverifiedSuccess.join(', ')}`,
    )
  }
  for (const [stageId, code] of results) {
    if (remaining.has(stageId)) {
      failed += 1
      if (code !== 0) {
        logger.fail(`Approve ${stageId} exited ${code}`)
      }
      continue
    }
    if (code === 0) {
      approved += 1
      continue
    }
    const entry = entries.find(candidate => candidate.stageId === stageId)
    if (entry?.name && entry.version && entry.shasum) {
      // eslint-disable-next-line no-await-in-loop
      const published = (await fetchVersionTrust(entry.name))[entry.version]
      if (
        published?.shasum === entry.shasum &&
        typeof published.integrity === 'string' &&
        published.integrity.length > 0
      ) {
        approved += 1
        logger.success(
          `Approve ${stageId} completed in the browser; verified ${entry.name}@${entry.version} on the registry.`,
        )
        continue
      }
    }
    failed += 1
    logger.fail(`Approve ${stageId} exited ${code}`)
  }
  return { approved, failed }
}

async function authorizeGatedNpmRelease(
  entry: StageListEntry | undefined,
  stageId: string,
  config: {
    authorizeRelease: typeof authorizeNpmReleaseApproval
    sourceSha?: string | undefined
  },
): Promise<void> {
  if (!entry?.name || !entry.version || !entry.shasum) {
    throw new Error('Approval lacks a complete release identity.')
  }
  await config.authorizeRelease(
    {
      registry: 'npm',
      name: entry.name,
      version: entry.version,
      sourceSha: config.sourceSha ?? (await npmReleaseSourceSha(entry.version)),
    },
    stageId,
    `sha1-${entry.shasum}`,
  )
}

export async function runApprove(config: ApproveConfig): Promise<void> {
  const { dryRun, yes } = {
    __proto__: null,
    ...config,
  } as ApproveConfig
  const stage = resolveApproveStageCollaborators(config)
  const promptMode = yes ? 'assume-yes' : 'interactive'
  // Identity, not just auth: staged entries are maintainer-visible, so a
  // wrong-account login reads an empty stage list and the approve silently
  // no-ops. ensureNpmIdentity covers logged-out (delegates to login.mts) AND
  // wrong-user (TTY: consented logout/login rotation; otherwise fail loud).
  const layout = stage.resolveLayout(rootPath)
  const publishContext =
    config.publishContext ?? resolveNpmPublishContext(layout)
  const gates = resolveApproveGateCollaborators(config, publishContext)
  if (
    !(await stage.ensureIdentity(layout.versionSource.name, { publishContext }))
  ) {
    process.exitCode = 1
    return
  }
  const verifiedEntries = await collectVerifiedApproveEntries({
    downloadStagedTarball:
      config.downloadStagedTarball ?? defaultDownloadStagedTarball,
    layout,
    expectedStage: config.expectedStage,
    stage,
  })
  if (!verifiedEntries) {
    return
  }

  const selected = await prepareSelectedApproveTargets({
    dryRun,
    layout,
    promptMode,
    stage,
    verifiedEntries,
  })
  if (!selected) {
    return
  }
  await gateAndApproveSelection({
    config,
    gates,
    selected,
    stage,
    verifiedEntries,
  })
}

async function prepareSelectedApproveTargets(config: {
  dryRun: boolean
  layout: NpmWorkspaceLayout
  promptMode: 'assume-yes' | 'interactive'
  stage: ApproveStageCollaborators
  verifiedEntries: StageListEntry[]
}): Promise<string[] | undefined> {
  const { dryRun, layout, promptMode, stage, verifiedEntries } = config
  if (layout.kind === 'single' && verifiedEntries.length !== 1) {
    logger.fail(
      `Cannot select one approval. Where: ${layout.versionSource.name}. Saw ${verifiedEntries.length} eligible local stages; wanted exactly one. Fix: reject stale local stages, then retry npm:approve.`,
    )
    process.exitCode = 1
    return
  }

  const selected = await selectApproveTargets({
    choices: buildApproveChoices(verifiedEntries),
    promptCheckbox: stage.promptCheckbox,
    promptMode,
  })
  if (selected.length === 0) {
    logger.log('Nothing selected; exiting.')
    return
  }

  if (dryRun) {
    logPlannedApprovals(selected, verifiedEntries)
    return undefined
  }
  return selected
}

function stageApproveArguments(
  command: NpmStageCommand,
  stageId: string,
  otp: string | undefined,
): string[] {
  return [
    ...command.argsPrefix,
    'stage',
    'approve',
    stageId,
    ...(otp ? ['--otp', otp] : []),
  ]
}

async function gateAndApproveSelection(config: {
  config: ApproveConfig
  gates: ApproveGateCollaborators
  selected: readonly string[]
  stage: ApproveStageCollaborators
  verifiedEntries: readonly StageListEntry[]
}): Promise<void> {
  const {
    config: approveConfig,
    gates,
    selected,
    stage,
    verifiedEntries,
  } = config
  const { approved, failed } = await approveGatedSelection(selected, {
    entries: verifiedEntries,
    fetchVersionTrust: stage.fetchVersionTrust,
    listStaged: stage.listStaged,
    otp: approveConfig.otp,
    resolveStageCommand: gates.resolveStageCommand,
    runTty: gates.runTty,
    authorizeRelease:
      approveConfig.authorizeRelease ?? authorizeNpmReleaseApproval,
    sourceSha: approveConfig.sourceBinding?.sourceSha,
  })
  if (failed > 0) {
    logger.fail(`${failed}/${selected.length} failed; ${approved} approved`)
    process.exitCode = 1
    return
  }
  logger.success(`Approved ${approved} package${approved === 1 ? '' : 's'}`)
}

export async function runNpmApprove(
  request: NpmApproveRequest,
): Promise<NpmApproveResult> {
  const stage = request.expectedStage
  const dependencies = request.dependencies ?? {}
  const listStaged = dependencies.listStaged ?? listStagedPackages
  const isPublished = dependencies.isPublished ?? isAlreadyPublished
  const fetchVersionTrust =
    dependencies.fetchVersionTrust ?? fetchVersionTrustInfo
  const priorExitCode = process.exitCode
  process.exitCode = 0
  try {
    const publishContext =
      dependencies.publishContext ??
      resolveNpmPublishContext({ versionSource: { name: stage.name } })
    if (
      !(await (dependencies.ensureIdentity ?? ensureNpmIdentity)(stage.name, {
        publishContext,
      }))
    ) {
      return { status: 'refused', stage }
    }
    const staged = await listStaged()
    const matches = staged.filter(entry => entry.stageId === stage.stageId)
    if (
      matches.length === 0 &&
      (await isPublished(stage.name, stage.version))
    ) {
      return (
        (await verifiedPublishedResult(request, fetchVersionTrust)) ?? {
          status: 'refused',
          stage,
        }
      )
    }
    if (!isExactStageMatch(matches, stage)) {
      return { status: 'refused', stage }
    }
    if (await isPublished(stage.name, stage.version)) {
      return (
        (await verifiedPublishedResult(request, fetchVersionTrust)) ?? {
          status: 'refused',
          stage,
        }
      )
    }
    await runApprove({
      ...dependencies,
      dryRun: request.dryRun ?? false,
      expectedStage: stage,
      otp: request.otp,
      sourceBinding: request.sourceBinding,
      yes: true,
    })
    return completeNpmApproval({
      fetchVersionTrust,
      isPublished,
      request,
      stage,
    })
  } finally {
    process.exitCode = priorExitCode
  }
}

function isExactStageMatch(
  matches: StageListEntry[],
  stage: NonNullable<ApproveConfig['expectedStage']>,
): boolean {
  const match = matches[0]
  return (
    matches.length === 1 &&
    match?.name === stage.name &&
    match?.version === stage.version &&
    match?.shasum === stage.shasum
  )
}

async function verifiedPublishedResult(
  request: NpmApproveRequest,
  fetchVersionTrust: NonNullable<ApproveConfig['fetchVersionTrust']>,
): Promise<NpmApproveResult | undefined> {
  const stage = request.expectedStage
  const version = (await fetchVersionTrust(stage.name))[stage.version]
  if (
    version?.shasum !== stage.shasum ||
    typeof version?.integrity !== 'string' ||
    version.integrity.length === 0
  ) {
    return undefined
  }
  return {
    status: 'already-published',
    stage,
    registry: { integrity: version.integrity, published: true },
  }
}

async function completeNpmApproval(config: {
  fetchVersionTrust: NonNullable<ApproveConfig['fetchVersionTrust']>
  isPublished: NonNullable<ApproveConfig['isPublished']>
  request: NpmApproveRequest
  stage: NonNullable<ApproveConfig['expectedStage']>
}): Promise<NpmApproveResult> {
  const { fetchVersionTrust, isPublished, request, stage } = config
  if (request.dryRun && process.exitCode === 0) {
    return { status: 'dry-run', stage }
  }
  if (
    process.exitCode !== 0 ||
    !(await isPublished(stage.name, stage.version))
  ) {
    return { status: 'refused', stage }
  }
  const version = (await fetchVersionTrust(stage.name))[stage.version]
  if (version?.shasum !== stage.shasum || !version?.integrity) {
    return { status: 'refused', stage }
  }
  return {
    status: 'approved',
    stage,
    registry: { integrity: version.integrity, published: true },
  }
}
