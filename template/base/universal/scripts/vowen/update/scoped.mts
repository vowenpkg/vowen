import path from 'node:path'
import process from 'node:process'
import { existsSync, readFileSync } from 'node:fs'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { TAZE_PASS_THIRD_PARTY_ARGS } from '../constants/taze-passes.mts'
import { SOAK_DAYS } from '../constants/soak.mts'
import { isKeelSourcedPackage } from '../constants/vowen-scopes.mts'
import { REPO_ROOT } from '../paths.mts'
import { sharedNodeModulesBinTazePath } from '../paths/util.mts'
import {
  getScriptLogger,
  scriptStdio,
  writeScriptStderr,
  writeScriptStdout,
} from '../process/script-output.mts'
import { withSfwChildEnv } from '../process/sfw-ca-env.mts'
import { collectPackumentFailures } from '../lib/taze-output.mts'
import { getUpdateSoakDays } from './categories.mts'
import { resolvePackageJsonPath } from '../paths.mts'
import { sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath } from '../paths/util.mts'
import {
  advanceAdminTsrsPin,
  recordAdminSoakExclusions,
  recordCategorySoakExclusions,
} from './admin-soak.mts'

const logger = getScriptLogger()

export interface ScopedToolUpdateConfig {
  readonly packages: readonly string[]
  readonly externalTools: readonly string[]
  readonly allExternalTools?: boolean | undefined
  readonly forceSoak?: boolean | undefined
  readonly actions?: boolean | undefined
  readonly dryRun?: boolean | undefined
  readonly root?: string | undefined
}

export interface ScopedUpdateStep {
  readonly id: string
  readonly command: string
  readonly args: readonly string[]
  readonly packages?: readonly string[] | undefined
  readonly soakDays?: number | undefined
}

export interface ScopedUpdateDeps {
  readonly run?:
    | ((step: ScopedUpdateStep, root: string) => Promise<number>)
    | undefined
  readonly reconcile?: (() => Promise<number>) | undefined
  readonly reconcilePackages?: (() => Promise<number>) | undefined
  readonly recordSoakExclusions?:
    | ((packages: readonly string[]) => Promise<number>)
    | undefined
  readonly advancePrereleasePins?:
    | ((packages: readonly string[], root: string) => Promise<void>)
    | undefined
  readonly syncKeelPins?: (() => void | Promise<void>) | undefined
}

export function buildScopedToolUpdateSteps(
  config: ScopedToolUpdateConfig,
): ScopedUpdateStep[] {
  const root = config.root ?? REPO_ROOT
  const packages = [...new Set(config.packages)]
  const tools = [...new Set(config.externalTools)]
  for (const name of [...packages, ...tools]) {
    if (!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name)) {
      throw new Error(
        `Invalid scoped tool name. Where: update selection. Saw ${name}; wanted an exact package or tool name. Fix: correct the command registry.`,
      )
    }
  }
  const steps: ScopedUpdateStep[] = []
  if (packages.length) {
    steps.push(...buildScopedPackageUpdateSteps(packages, config, root))
  }
  for (let i = 0, { length } = tools; i < length; i += 1) {
    const name = tools[i]!
    steps.push({
      id: `external:${name}`,
      command: process.execPath,
      args: [
        'scripts/vowen/external-tools/update.mts',
        '--tool',
        name,
        '--apply',
      ],
    })
  }
  if (config.allExternalTools) {
    steps.push({
      id: 'external:all',
      command: process.execPath,
      args: [
        'scripts/vowen/update/external-tools.mts',
        '--soak-days',
        String(SOAK_DAYS),
        ...(config.dryRun ? ['--dry-run'] : []),
        ...(config.forceSoak ? ['--force-soak'] : []),
      ],
    })
  }
  if (config.actions) {
    steps.push({
      id: 'actions:compile',
      command: process.execPath,
      args: ['scripts/vowen/sync-gh-aw-action-pins.mts'],
    })
    steps.push({
      id: 'actions:verify',
      command: process.execPath,
      args: ['scripts/vowen/sync-inline-action-pins.mts', '--strict'],
    })
  }
  return steps
}

export function buildScopedPackageUpdateSteps(
  packages: readonly string[],
  config: ScopedToolUpdateConfig,
  root: string,
): ScopedUpdateStep[] {
  const groups = new Map<number, string[]>()
  for (let i = 0, { length } = packages; i < length; i += 1) {
    const name = packages[i]!
    const days = config.forceSoak
      ? 0
      : isKeelSourcedPackage(name)
        ? 0
        : getUpdateSoakDays(name)
    const group = groups.get(days) ?? []
    group.push(name)
    groups.set(days, group)
  }
  const steps: ScopedUpdateStep[] = []
  const entries = [...groups]
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const soakDays = entry[0]
    const names = entry[1]
    const args: string[] = []
    for (let index = 0; index < TAZE_PASS_THIRD_PARTY_ARGS.length; index += 1) {
      const arg = TAZE_PASS_THIRD_PARTY_ARGS[index]!
      if (arg === '--exclude') {
        index += 1
        continue
      }
      if (arg === '--maturity-period') {
        args.push(arg, String(soakDays))
        index += 1
        continue
      }
      args.push(arg)
    }
    steps.push({
      id: `packages:update:${soakDays}d`,
      command: sharedNodeModulesBinTazePath(root),
      args: [...args, '--include', names.join(',')],
      packages: names,
      soakDays,
    })
  }
  return steps
}

async function invokeScopedUpdate(
  step: ScopedUpdateStep,
  root: string,
): Promise<number> {
  const result = await withSfwChildEnv(env =>
    spawn(step.command, [...step.args], {
      cwd: root,
      env,
      stdio: scriptStdio(['inherit', 'pipe', 'pipe']),
      stdioString: true,
      throws: false,
      shell: isWin32() && step.command !== process.execPath,
    }),
  )
  writeScriptStdout(result.stdout ?? '')
  writeScriptStderr(result.stderr ?? '')
  if (step.id === 'packages:update' && result.code === 0) {
    const failures = collectPackumentFailures(
      `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    )
    if (failures.length > 0) {
      logger.fail(
        `Scoped taze update failed to resolve ${failures.length} package(s): ${failures.toSorted().join(', ')}.`,
      )
      return 1
    }
  }
  return result.code ?? 1
}

async function reconcileScopedToolUpdate(): Promise<number> {
  const previous = process.exitCode
  process.exitCode = 0
  try {
    const { runStableAliasAndPatchPass, runTelemetryScanPass } =
      await import('../update.mts')
    const result = await runStableAliasAndPatchPass()
    if (!result.patchGateBlocked && !process.exitCode) {
      runTelemetryScanPass()
    }
    return typeof process.exitCode === 'number' ? process.exitCode : 1
  } finally {
    process.exitCode = previous
  }
}

function validateScopedUpdateRoot(
  config: ScopedToolUpdateConfig,
  deps: ScopedUpdateDeps,
): void {
  if (
    config.packages.length &&
    config.root &&
    path.resolve(config.root) !== REPO_ROOT &&
    !deps.reconcile
  ) {
    throw new Error(
      'Scoped update cannot reconcile another checkout. Where: update root. Saw a different repository; wanted the active repository. Fix: run the updater from that repository root.',
    )
  }
}

export async function runScopedToolUpdate(
  config: ScopedToolUpdateConfig,
  deps: ScopedUpdateDeps = {},
): Promise<number> {
  if (config.dryRun) {
    return logScopedDryRun(config)
  }
  validateScopedUpdateRoot(config, deps)
  return await executeScopedToolUpdate(config, deps)
}

function logScopedDryRun(config: ScopedToolUpdateConfig): number {
  const steps = buildScopedToolUpdateSteps(config)
  logger.write(
    `${JSON.stringify({ steps, reconcileLockfile: config.packages.length > 0 })}\n`,
  )
  return 0
}

async function executeScopedToolUpdate(
  config: ScopedToolUpdateConfig,
  deps: ScopedUpdateDeps,
): Promise<number> {
  const steps = buildScopedToolUpdateSteps(config)
  const run = deps.run ?? invokeScopedUpdate
  const state: ScopedUpdateState = {
    code: 0,
    externalSweepStarted: false,
    packagesReconciled: false,
    touchedPackages: false,
  }
  try {
    state.code = await runScopedSteps(steps, config, deps, run, state)
  } catch (error) {
    state.code = 1
    throw error
  } finally {
    if (state.externalSweepStarted) {
      state.code = await dogfoodExternalUpdates(config, run, state.code)
    }
    if (state.touchedPackages && !state.packagesReconciled) {
      const reconciled = await (deps.reconcile ?? reconcileScopedToolUpdate)()
      if (state.code === 0) {
        state.code = reconciled
      }
    }
  }
  return state.code
}

interface ScopedUpdateState {
  code: number
  externalSweepStarted: boolean
  packagesReconciled: boolean
  touchedPackages: boolean
}

async function runScopedSteps(
  steps: readonly ScopedUpdateStep[],
  config: ScopedToolUpdateConfig,
  deps: ScopedUpdateDeps,
  run: ScopedRun,
  state: ScopedUpdateState,
): Promise<number> {
  let hasPackageSteps = false
  for (const step of steps) {
    state.touchedPackages ||= step.packages !== undefined
    hasPackageSteps ||= step.packages !== undefined
    state.externalSweepStarted ||= step.id === 'external:all'
    const code = await run(step, config.root ?? REPO_ROOT)
    if (code !== 0) {
      return code
    }
    const soakCode = await recordScopedCategorySoak(step, config, deps)
    if (soakCode !== 0) {
      return soakCode
    }
  }
  if (hasPackageSteps && config.forceSoak) {
    const forcedCode = await runForcedPackageUpdates(config, deps, run)
    state.packagesReconciled = forcedCode === 0
    if (forcedCode !== 0) {
      return forcedCode
    }
  }
  return 0
}

async function recordScopedCategorySoak(
  step: ScopedUpdateStep,
  config: ScopedToolUpdateConfig,
  deps: ScopedUpdateDeps,
): Promise<number> {
  if (
    !step.packages ||
    config.forceSoak ||
    (step.soakDays ?? SOAK_DAYS) >= SOAK_DAYS
  ) {
    return 0
  }
  if (deps.recordSoakExclusions) {
    return await deps.recordSoakExclusions(step.packages)
  }
  return await recordCategorySoakExclusions(
    step.packages,
    config.root ?? REPO_ROOT,
  )
}

type ScopedRun = NonNullable<ScopedUpdateDeps['run']>

async function runForcedPackageUpdates(
  config: ScopedToolUpdateConfig,
  deps: ScopedUpdateDeps,
  run: ScopedRun,
): Promise<number> {
  const root = config.root ?? REPO_ROOT
  await advanceForcedPins(config.packages, root, deps)
  const code = await recordForcedSoakExclusions(config.packages, root, deps)
  if (code !== 0) {
    return code
  }
  await syncForcedKeelPins(root, deps)
  const dogfoodCode = await dogfoodPackageUpdates(root, run)
  if (dogfoodCode !== 0) {
    return dogfoodCode
  }
  return await (
    deps.reconcilePackages ??
    deps.reconcile ??
    reconcileScopedToolUpdate
  )()
}

async function advanceForcedPins(
  packages: readonly string[],
  root: string,
  deps: ScopedUpdateDeps,
): Promise<void> {
  if (deps.advancePrereleasePins) {
    await deps.advancePrereleasePins(packages, root)
    return
  }
  if (packages.includes('tsrs')) {
    await advanceAdminTsrsPin(root)
  }
}

async function recordForcedSoakExclusions(
  packages: readonly string[],
  root: string,
  deps: ScopedUpdateDeps,
): Promise<number> {
  return deps.recordSoakExclusions
    ? deps.recordSoakExclusions(packages)
    : recordAdminSoakExclusions(packages, root)
}

async function syncForcedKeelPins(
  root: string,
  deps: ScopedUpdateDeps,
): Promise<void> {
  const canonicalPath =
    sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(root)
  if (!existsSync(canonicalPath)) {
    return
  }
  if (deps.syncKeelPins) {
    await deps.syncKeelPins()
    return
  }
  const { applyKeelPinLockstepPass } = await import('../update.mts')
  applyKeelPinLockstepPass()
}

async function dogfoodPackageUpdates(
  root: string,
  run: ScopedRun,
): Promise<number> {
  if (!hasDogfoodWriter(root)) {
    return 0
  }
  return run(
    {
      id: 'packages:dogfood',
      command: 'pnpm',
      args: ['run', 'dogfood:write'],
    },
    root,
  )
}

async function dogfoodExternalUpdates(
  config: ScopedToolUpdateConfig,
  run: ScopedRun,
  priorCode: number,
): Promise<number> {
  const root = config.root ?? REPO_ROOT
  if (!hasDogfoodWriter(root)) {
    return priorCode
  }
  try {
    const code = await run(
      {
        id: 'external:dogfood',
        command: 'pnpm',
        args: ['run', 'dogfood:write'],
      },
      root,
    )
    return priorCode === 0 ? code : priorCode
  } catch {
    return priorCode === 0 ? 1 : priorCode
  }
}

function hasDogfoodWriter(root: string): boolean {
  const canonicalPath =
    sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(root)
  if (!existsSync(canonicalPath)) {
    return false
  }
  const packageJson = JSON.parse(
    readFileSync(resolvePackageJsonPath(root), 'utf8'),
  ) as { scripts?: Record<string, string> | undefined }
  return Boolean(packageJson.scripts?.['dogfood:write'])
}
