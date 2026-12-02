#!/usr/bin/env node
import { Buffer } from 'node:buffer'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '../vowen-helpers.mts'
import { parse } from 'yaml'
import { isPlainObject } from '../../../objects/plain-object.mts'

import {
  vowenReposPath,
  parseVowenRepos,
} from '../../../check/member-ci-fires-on-push.mts'
import { strictDelete } from '../../../fs/strict.mts'
import { runMigration } from '../../../migrations/runner.mts'
import type { MigrationCheckpoint } from '../../../migrations/runner.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ScriptResult } from '../../../process/script-result.mts'
import {
  getScriptArgs,
  getScriptLogger,
} from '../../../process/script-output.mts'
import { resolveReleaseSubject } from '../../../release/subject.mts'
import { runCapture } from '../../shared.mts'
import { npmScratchCwd } from '../shared.mts'
import {
  createSettingsMigration,
  planSettingsMigration,
  PUBLISH_FIRST,
  SETTINGS_MIGRATIONS,
  validateTrustConfig,
} from './migrations.mts'
import type { SettingsMigrationPlan } from './migrations.mts'
import { npmTrust, trustList } from './trust-sweep.mts'
import type { TrustConfig } from './trust-sweep.mts'
import type { TrustedPublisherBinding } from './trusted-publisher/collection.mts'
import { discoverWorkspacePackages } from '../workspace.mts'

export interface SettingsSweepState {
  plan: SettingsMigrationPlan
  checkpoint?: MigrationCheckpoint | undefined
}

export interface SettingsSweepSelection {
  apply: boolean
  filename: string | undefined
  vowen: boolean
  migration: string
  packages: string[]
}

function trustConfigFromBinding(binding: TrustedPublisherBinding): TrustConfig {
  return {
    environment: binding.environmentName,
    file: binding.workflowFilename,
    id: binding.id,
    permissions: [...binding.permissions],
    repository: binding.repository,
    type: binding.provider,
  }
}

async function readTrustConfigs(pkg: string): Promise<TrustConfig[]> {
  return (await trustList(pkg)).map(trustConfigFromBinding)
}

export function collectRepoPackages(root: string): string[] {
  const names = new Set(readSweepDeclaredPackages(root))
  if (existsSync(path.join(root, 'package.json'))) {
    const subject = resolveReleaseSubject(root)
    if (subject.private !== true && subject.name) {
      names.add(subject.name)
    }
    const packages = discoverWorkspacePackages(root)
    for (const pkg of packages) {
      names.add(pkg.name)
    }
  }
  return [...names].toSorted()
}

export function readSweepDeclaredPackages(root: string): string[] {
  const filename = path.join(root, '.config/repo/vowen.json')
  if (!existsSync(filename)) {
    return []
  }
  const config: unknown = JSON.parse(readFileSync(filename, 'utf8'))
  if (
    !isPlainObject(config) ||
    (config['release'] !== undefined && !isPlainObject(config['release']))
  ) {
    throw new Error(
      `Invalid release configuration. Where: ${filename}. Saw malformed settings, wanted an object with optional release settings. Fix: correct the repository configuration before selecting packages.`,
    )
  }
  const packages: unknown = isPlainObject(config['release'])
    ? config['release']['publishedPackages']
    : undefined
  if (packages === undefined) {
    return []
  }
  if (
    !Array.isArray(packages) ||
    packages.some(pkg => typeof pkg !== 'string' || !pkg.trim())
  ) {
    throw new Error(
      `Invalid published package list. Where: ${filename}. Saw invalid package names, wanted an array of nonempty strings. Fix: correct release.publishedPackages before selecting packages.`,
    )
  }
  return packages as string[]
}

export async function collectVowenPackages(root: string): Promise<string[]> {
  const repos = parseVowenRepos(await fs.readFile(vowenReposPath(root), 'utf8'))
  const names = new Set<string>()
  for (const repo of repos) {
    const memberRoot = path.join(path.dirname(root), repo.name)
    if (!existsSync(memberRoot)) {
      throw new Error(
        `Missing vowen checkout. Where: ${memberRoot}. Saw no directory, wanted the checkout needed for package discovery. Fix: clone the member or select explicit packages.`,
      )
    }
    const packages = collectRepoPackages(memberRoot)
    for (const name of packages) {
      names.add(name)
    }
  }
  return [...names].toSorted()
}

export async function saveSweepState(
  filename: string,
  state: SettingsSweepState,
): Promise<void> {
  const parent = path.dirname(filename)
  await fs.mkdir(parent, { recursive: true })
  const staging = await fs.mkdtemp(path.join(parent, '.npm-settings-'))
  try {
    const temporary = path.join(staging, 'state.json')
    await fs.writeFile(
      temporary,
      stringifyWithFormatting({ ...state }, getDefaultFormatting()),
      { mode: 0o600 },
    )
    await fs.rename(temporary, filename)
  } finally {
    await strictDelete(staging, { base: parent })
  }
}

export async function readGithubJson(endpoint: string): Promise<unknown> {
  const result = await runCapture('gh', ['api', endpoint], npmScratchCwd())
  if (result.code !== 0) {
    throw new Error(
      `GitHub settings read failed. Where: ${endpoint}. Saw exit ${result.code}, wanted a successful read. Fix: restore GitHub authentication and retry.`,
    )
  }
  return JSON.parse(result.stdout)
}

export async function verifyPublisherWorkflow(
  config: TrustConfig,
): Promise<void> {
  // Restrict dynamic endpoint components to a repository slug and a basename.
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(config.repository ?? '') ||
    !/^[\w.-]+\.ya?ml$/.test(config.file ?? '')
  ) {
    throw new Error(
      'Invalid workflow reference. Where: npm settings. Saw an invalid repository or filename, wanted owner/repo and a YAML basename. Fix: correct the saved plan.',
    )
  }
  const prefix = `repos/${config.repository}`
  const response = await readGithubJson(
    `${prefix}/contents/.github/workflows/${config.file}`,
  )
  if (
    !isPlainObject(response) ||
    response['encoding'] !== 'base64' ||
    typeof response['content'] !== 'string' ||
    !response['content']
  ) {
    throw new Error(
      `Missing published workflow. Where: ${config.repository}/${config.file}. Saw no file contents, wanted the replacement workflow. Fix: deploy the renamed workflow before changing registry settings.`,
    )
  }
  const workflow: unknown = parse(
    Buffer.from(response['content'], 'base64').toString('utf8'),
  )
  if (!isPlainObject(workflow) || !isPlainObject(workflow['jobs'])) {
    throw new Error(
      'Invalid published workflow. Where: npm settings verification. Saw no jobs mapping, wanted an executable workflow. Fix: deploy a valid replacement workflow.',
    )
  }
  if (config.environment) {
    const expected = config.environment
    const found = Object.values(workflow['jobs']).some(job =>
      workflowJobUsesEnvironment(job, expected),
    )
    if (!found) {
      throw new Error(
        `Workflow environment differs. Where: ${config.repository}/${config.file}. Saw no ${expected} job environment, wanted the saved target. Fix: deploy the matching workflow first.`,
      )
    }
    await verifyPublisherEnvironment(config.repository!, expected)
  }
}

export async function verifyPublisherEnvironment(
  repository: string,
  expected: string,
): Promise<void> {
  const environment = await readGithubJson(
    `repos/${repository}/environments/${encodeURIComponent(expected)}`,
  )
  const policy = isPlainObject(environment)
    ? environment['deployment_branch_policy']
    : undefined
  if (
    !isPlainObject(policy) ||
    (policy['protected_branches'] !== true &&
      policy['custom_branch_policies'] !== true)
  ) {
    throw new Error(
      `Publish environment is unrestricted. Where: ${repository}/${expected}. Saw no branch policy, wanted deployment restrictions. Fix: complete the GitHub settings sweep before changing npm settings.`,
    )
  }
}

export function workflowJobUsesEnvironment(
  job: unknown,
  expected: string,
): boolean {
  if (!isPlainObject(job)) {
    return false
  }
  const environment = job['environment']
  const value =
    typeof environment === 'string'
      ? environment
      : isPlainObject(environment)
        ? environment['name']
        : undefined
  return (
    typeof value === 'string' &&
    (value === expected ||
      (value.startsWith('${{') &&
        (value.includes(`'${expected}'`) || value.includes(`"${expected}"`))))
  )
}

export function parseSettingsSweepArgs(args: string[]): SettingsSweepSelection {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      fix: { type: 'boolean' },
      vowen: { type: 'boolean' },
      state: { type: 'string' },
      migration: { type: 'string', default: 'publish-first' },
    },
  })
  if (!SETTINGS_MIGRATIONS.some(rule => rule.id === values.migration)) {
    throw new Error(
      `Unknown npm settings migration. Where: --migration. Saw ${values.migration}, wanted ${PUBLISH_FIRST.id}. Fix: select an installed migration rule.`,
    )
  }
  if (values.fix && !values.state) {
    throw new Error(
      'Missing migration state path. Where: --fix. Saw no --state, wanted durable progress and recovery settings. Fix: pass --state with a local JSON path.',
    )
  }
  return {
    apply: values.fix === true,
    filename: values.state ? path.resolve(values.state) : undefined,
    vowen: values.vowen === true,
    migration: values.migration,
    packages: positionals,
  }
}

export async function readSweepState(
  filename: string,
): Promise<SettingsSweepState> {
  const state: unknown = JSON.parse(await fs.readFile(filename, 'utf8'))
  if (
    !isPlainObject(state) ||
    !isPlainObject(state['plan']) ||
    typeof state['plan']['rule'] !== 'string' ||
    !Array.isArray(state['plan']['changes'])
  ) {
    throw new Error(
      `Invalid migration state. Where: ${filename}. Saw an invalid plan, wanted a migration rule and changes array. Fix: recover a valid saved state before resuming.`,
    )
  }
  for (const change of state['plan']['changes']) {
    if (
      !isPlainObject(change) ||
      typeof change['pkg'] !== 'string' ||
      !change['pkg'].trim() ||
      !isPlainObject(change['before']) ||
      !isPlainObject(change['after'])
    ) {
      throw new Error(
        `Invalid migration change. Where: ${filename}. Saw an incomplete change, wanted a package and source/target bindings. Fix: recover the original saved plan.`,
      )
    }
    validateTrustConfig(change['before'])
    validateTrustConfig(change['after'])
  }
  validateSweepCheckpoint(state['checkpoint'], filename)
  return state as unknown as SettingsSweepState
}

export function validateSweepCheckpoint(
  checkpoint: unknown,
  filename: string,
): void {
  if (
    checkpoint !== undefined &&
    (!isPlainObject(checkpoint) ||
      typeof checkpoint['migrationId'] !== 'string' ||
      typeof checkpoint['revision'] !== 'string' ||
      !Array.isArray(checkpoint['completed']) ||
      checkpoint['completed'].some(id => typeof id !== 'string') ||
      (checkpoint['active'] !== undefined &&
        typeof checkpoint['active'] !== 'string'))
  ) {
    throw new Error(
      `Invalid migration checkpoint. Where: ${filename}. Saw malformed progress, wanted a migration ID, revision, and completed step IDs. Fix: recover the original checkpoint.`,
    )
  }
}

export async function prepareSweepState(
  selection: SettingsSweepSelection,
): Promise<SettingsSweepState> {
  if (selection.filename && existsSync(selection.filename)) {
    const state = await readSweepState(selection.filename)
    if (
      selection.packages.length ||
      selection.vowen ||
      state.plan.rule !== selection.migration
    ) {
      throw new Error(
        'Saved migration selection differs. Where: --state. Saw a saved plan with new package selection or another rule, wanted an unchanged resume. Fix: resume with only --state and the matching --migration.',
      )
    }
    return state
  }
  const packages = [
    ...selection.packages,
    ...(selection.vowen ? await collectVowenPackages(REPO_ROOT) : []),
  ]
  if (!packages.length) {
    throw new Error(
      'Missing package selection. Where: npm settings sweep. Saw no packages, wanted package names or --vowen. Fix: select the packages to inspect.',
    )
  }
  const rule = SETTINGS_MIGRATIONS.find(
    entry => entry.id === selection.migration,
  )
  if (!rule) {
    throw new Error(
      'Missing settings migration rule. Where: package planning. Saw an unknown rule ID, wanted an installed rule. Fix: select an installed migration.',
    )
  }
  return { plan: await planSettingsMigration(packages, rule, readTrustConfigs) }
}

export async function executeSettingsSweep(
  selection: SettingsSweepSelection,
): Promise<ScriptResult> {
  const state = await prepareSweepState(selection)
  const rule = SETTINGS_MIGRATIONS.find(entry => entry.id === state.plan.rule)
  if (!rule) {
    throw new Error(
      'Missing settings migration rule. Where: saved plan. Saw an unknown rule ID, wanted an installed rule. Fix: restore the matching migration implementation.',
    )
  }
  const migration = createSettingsMigration(
    state.plan,
    {
      read: readTrustConfigs,
      write: npmTrust,
      verifyWorkflow: verifyPublisherWorkflow,
    },
    { rule, activeStep: state.checkpoint?.active },
  )
  const checkpoint = await runMigration(migration, {
    apply: selection.apply,
    checkpoint: state.checkpoint,
    save: selection.filename
      ? async next => {
          await saveSweepState(selection.filename!, {
            plan: state.plan,
            checkpoint: next,
          })
        }
      : undefined,
  })
  const remaining = migration.steps.length - checkpoint.completed.length
  const logger = getScriptLogger()
  for (const change of state.plan.changes) {
    logger.log(
      `${change.pkg}: ${change.before.file} / ${change.before.environment ?? '(none)'} → ${change.after.file} / ${change.after.environment ?? '(none)'}`,
    )
  }
  logger.log(
    `npm settings sweep: ${checkpoint.completed.length} verified, ${remaining} pending${selection.apply ? '' : ' (read-only)'}.`,
  )
  return {
    exitCode: 0,
    data: {
      migration: migration.id,
      revision: migration.revision,
      changes: state.plan.changes.map(change => ({
        __proto__: null,
        ...change,
        status: checkpoint.completed.includes(change.pkg)
          ? 'complete'
          : 'pending',
      })),
      completed: checkpoint.completed.length,
      pending: remaining,
    },
  }
}

export async function withSweepStateLock<T>(
  filename: string,
  run: () => Promise<T>,
): Promise<T> {
  const lock = `${filename}.lock`
  await fs.mkdir(path.dirname(lock), { recursive: true })
  const handle = await fs.open(lock, 'wx', 0o600)
  try {
    return await run()
  } finally {
    await handle.close()
    await strictDelete(lock, { base: path.dirname(lock) })
  }
}

export async function main(): Promise<ScriptResult> {
  const selection = parseSettingsSweepArgs(getScriptArgs())
  if (selection.apply) {
    return withSweepStateLock(selection.filename!, async () =>
      executeSettingsSweep(selection),
    )
  } else {
    return executeSettingsSweep(selection)
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'audits npm registry settings and applies resumable naming migrations',
  help: 'Usage: node .vowen/scripts/registry/npm/settings/sweep.mts [packages…] [--vowen] [--migration publish-first] [--fix --state <file>] [--json]\nResume with --fix --state <file>. Audit without --fix never writes settings or checkpoints.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
