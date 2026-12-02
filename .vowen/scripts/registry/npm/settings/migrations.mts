import crypto from 'node:crypto'

import type { Migration } from '../../../migrations/runner.mts'
import type { TrustConfig } from './trust-sweep.mts'

export interface SettingsMigrationRule {
  id: string
  workflows: Readonly<Record<string, string>>
  environments: Readonly<Record<string, string>>
}

export const PUBLISH_FIRST: SettingsMigrationRule = {
  environments: { 'npm-publish': 'publish-npm' },
  id: 'publish-first',
  workflows: {
    'npm-publish.yml': 'publish-npm.yml',
    'npm-publish-napi.yml': 'publish-npm-addons.yml',
    'npm-publish-packages.yml': 'publish-npm-packages.yml',
  },
}

export const SETTINGS_MIGRATIONS: readonly SettingsMigrationRule[] = [
  PUBLISH_FIRST,
]

export interface SettingsChange {
  pkg: string
  before: TrustConfig
  after: TrustConfig
}

export interface SettingsMigrationPlan {
  rule: string
  changes: SettingsChange[]
}

export interface SettingsMigrationDependencies {
  read(pkg: string): Promise<readonly TrustConfig[]>
  write(args: string[]): Promise<{ code: number }>
  verifyWorkflow(config: TrustConfig): Promise<void>
}

export function validateTrustConfig(config: TrustConfig): void {
  if (
    config.type !== 'github' ||
    !config.repository ||
    !config.file ||
    !Array.isArray(config.permissions) ||
    config.permissions.some(
      permission =>
        !['createPackage', 'createStagedPackage'].includes(permission),
    )
  ) {
    throw new Error(
      'Unsupported publisher settings. Where: npm migration. Saw an incomplete or unsupported binding, wanted a GitHub binding with known permissions. Fix: inspect the registry settings before migrating.',
    )
  }
}

export function sameTrustConfig(
  left: TrustConfig | undefined,
  right: TrustConfig,
): boolean {
  return (
    left !== undefined &&
    left.type === right.type &&
    left.repository === right.repository &&
    left.file === right.file &&
    (left.environment ?? '') === (right.environment ?? '') &&
    JSON.stringify([...(left.permissions ?? [])].toSorted()) ===
      JSON.stringify([...(right.permissions ?? [])].toSorted())
  )
}

export function migrateTrustConfig(
  current: TrustConfig,
  rule: SettingsMigrationRule,
): TrustConfig {
  validateTrustConfig(current)
  const workflowFilename = Object.hasOwn(rule.workflows, current.file!)
    ? rule.workflows[current.file!]!
    : current.file
  const environmentName =
    current.environment && Object.hasOwn(rule.environments, current.environment)
      ? rule.environments[current.environment]!
      : current.environment
  const migrated =
    workflowFilename !== current.file || environmentName !== current.environment
  return {
    ...current,
    environment: environmentName,
    file: workflowFilename,
    permissions: migrated ? ['createStagedPackage'] : [...current.permissions!],
  }
}

export async function planSettingsMigration(
  packages: readonly string[],
  rule: SettingsMigrationRule,
  read: SettingsMigrationDependencies['read'],
): Promise<SettingsMigrationPlan> {
  const changes: SettingsChange[] = []
  const names = [...new Set(packages)].toSorted()
  for (let i = 0, { length } = names; i < length; i += 1) {
    const pkg = names[i]!
    const current = await read(pkg)
    for (const binding of current) {
      validateTrustConfig(binding)
    }
    const sources = current.filter(binding => {
      const target = migrateTrustConfig(binding, rule)
      return !sameTrustConfig(binding, target)
    })
    if (sources.length === 0) {
      continue
    }
    if (sources.length !== 1) {
      throw new Error(
        `Publisher migration is ambiguous. Where: ${pkg}. Saw ${sources.length} legacy bindings, wanted one exact source. Fix: inspect and remove duplicate legacy rows before migrating.`,
      )
    }
    const before = sources[0]!
    const after = migrateTrustConfig(before, rule)
    const targets = current.filter(binding => sameTrustConfig(binding, after))
    const expectedRows = 1 + targets.length
    if (targets.length > 1 || current.length !== expectedRows) {
      throw new Error(
        `Publisher migration is ambiguous. Where: ${pkg}. Saw unrelated or duplicate target bindings, wanted only one source and at most one target. Fix: inspect the registry rows before migrating.`,
      )
    }
    changes.push({ pkg, before, after })
  }
  return { rule: rule.id, changes }
}

function inspectSettingsRows(
  rows: readonly TrustConfig[],
  change: SettingsChange,
): { source: TrustConfig | undefined; target: TrustConfig | undefined } {
  for (const row of rows) {
    validateTrustConfig(row)
  }
  const sources = rows.filter(row => sameTrustConfig(row, change.before))
  const targets = rows.filter(row => sameTrustConfig(row, change.after))
  if (
    sources.length > 1 ||
    targets.length > 1 ||
    rows.length !== sources.length + targets.length
  ) {
    throw new Error(
      `Publisher drifted. Where: ${change.pkg}. Saw ambiguous registry rows, wanted only the recorded source and target. Fix: audit this package again.`,
    )
  }
  return { source: sources[0], target: targets[0] }
}

export function trustConfigArgs(pkg: string, config: TrustConfig): string[] {
  validateTrustConfig(config)
  return [
    'github',
    pkg,
    '--file',
    config.file!,
    '--repo',
    config.repository!,
    ...(config.environment ? ['--env', config.environment] : []),
    ...(config.permissions!.includes('createPackage')
      ? ['--allow-publish']
      : []),
    '--yes',
  ]
}

// eslint-disable-next-line complexity -- fail-closed row reconciliation
export async function applySettingsChange(
  change: SettingsChange,
  deps: SettingsMigrationDependencies,
  options?: { recovering?: boolean | undefined } | undefined,
): Promise<void> {
  const settings = { __proto__: null, ...options }
  const { recovering = false } = settings
  await deps.verifyWorkflow(change.after)
  let current = await deps.read(change.pkg)
  let observed = inspectSettingsRows(current, change)
  if (observed.target && !observed.source && current.length === 1) {
    return
  }
  if (!observed.source && !observed.target && !recovering) {
    throw new Error(
      `Publisher disappeared. Where: ${change.pkg}. Saw no source binding before a recorded attempt, wanted the saved source. Fix: inspect the deliberate or concurrent revocation before migrating.`,
    )
  }
  if (observed.source && !observed.source.id) {
    throw new Error(
      `Missing publisher ID. Where: ${change.pkg}. Saw a source binding without an ID, wanted an exact revocation target. Fix: refresh the registry read.`,
    )
  }
  if (!observed.target) {
    if (
      (await deps.write(trustConfigArgs(change.pkg, change.after))).code !== 0
    ) {
      throw new Error(
        `Publisher replacement failed. Where: ${change.pkg}. Saw an unverified replacement, wanted the saved target. Fix: restore authentication and resume.`,
      )
    }
    current = await deps.read(change.pkg)
    observed = inspectSettingsRows(current, change)
    if (!observed.target) {
      throw new Error(
        `Publisher replacement failed. Where: ${change.pkg}. Saw no verified target after create, wanted the saved target. Fix: inspect the registry before retrying.`,
      )
    }
  }
  if (observed.source) {
    if (
      (await deps.write(['revoke', change.pkg, `--id=${observed.source.id}`]))
        .code !== 0
    ) {
      throw new Error(
        `Publisher revoke failed. Where: ${change.pkg}. Saw a rejected legacy-row removal, wanted a successful exact revocation. Fix: restore authentication and resume.`,
      )
    }
  }
  current = await deps.read(change.pkg)
  observed = inspectSettingsRows(current, change)
  if (!observed.target || observed.source || current.length !== 1) {
    throw new Error(
      `Publisher cleanup failed. Where: ${change.pkg}. Saw an incomplete final row set, wanted exactly one target and no source. Fix: inspect the registry before retrying.`,
    )
  }
}

export async function restoreSettingsBinding(
  change: SettingsChange,
  deps: SettingsMigrationDependencies,
): Promise<void> {
  // Restore only a missing binding. Never overwrite a concurrent edit.
  const observed = await deps.read(change.pkg)
  if (observed.length === 0) {
    const restored = await deps.write(
      trustConfigArgs(change.pkg, change.before),
    )
    const reread = await deps.read(change.pkg)
    const rows = inspectSettingsRows(reread, change)
    if (
      restored.code !== 0 ||
      !rows.source ||
      rows.target ||
      reread.length !== 1
    ) {
      throw new Error(
        `Publisher recovery failed. Where: ${change.pkg}. Saw no verified binding after replacement failed, wanted the saved source. Fix: restore the source binding from the saved migration plan before publishing.`,
      )
    }
  }
}

export function createSettingsMigration(
  plan: SettingsMigrationPlan,
  deps: SettingsMigrationDependencies,
  options?:
    | {
        rule?: SettingsMigrationRule | undefined
        activeStep?: string | undefined
      }
    | undefined,
): Migration {
  const settings = { __proto__: null, ...options }
  const { rule = PUBLISH_FIRST, activeStep } = settings
  if (plan.rule !== rule.id) {
    throw new Error(
      `Migration rule differs. Where: npm settings plan. Saw ${plan.rule}, wanted ${rule.id}. Fix: use the rule that created this plan.`,
    )
  }
  for (const change of plan.changes) {
    validateTrustConfig(change.before)
    validateTrustConfig(change.after)
    if (
      change.before.repository !== change.after.repository ||
      !sameTrustConfig(change.after, migrateTrustConfig(change.before, rule))
    ) {
      throw new Error(
        `Publisher authority changed. Where: ${change.pkg}. Saw settings outside the canonical migration, wanted the recorded repository and staged-only target. Fix: regenerate the plan from the live source.`,
      )
    }
  }
  return {
    id: `npm-settings/${plan.rule}`,
    revision: crypto
      .createHash('sha256')
      .update(JSON.stringify(plan))
      .digest('hex'),
    steps: plan.changes.map(change => ({
      __proto__: null,
      id: change.pkg,
      async inspect() {
        const current = await deps.read(change.pkg)
        const observed = inspectSettingsRows(current, change)
        if (observed.target && !observed.source && current.length === 1) {
          await deps.verifyWorkflow(change.after)
          return 'complete'
        }
        if (!observed.source && !observed.target && activeStep !== change.pkg) {
          throw new Error(
            `Publisher disappeared. Where: ${change.pkg}. Saw no binding without a recorded migration attempt, wanted the saved source. Fix: investigate the revocation before resuming.`,
          )
        }
        return 'pending'
      },
      async apply() {
        await applySettingsChange(change, deps, {
          recovering: activeStep === change.pkg,
        })
      },
    })),
  }
}
