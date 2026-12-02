#!/usr/bin/env node

import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { parseArgs as parseNodeArgs } from 'node:util'

import { parseSigningIdentityHash } from '../../apple-sign.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { abortScript } from '../../process/script-result.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { logger, rootPath } from '../shared.mts'
import { openAppleSession, RUN_DIR } from './developer-id-cert.mts'
import {
  DEVELOPER_ID_PROFILE_SECRET,
  readDeveloperIdProfileConfig,
} from './developer-id-profile-config.mts'
import {
  DeveloperIdProfileValidationError,
  exportDeveloperIdProfileSecret,
  inspectDeveloperIdProfile,
} from './developer-id-profile-file.mts'
import {
  deleteDeveloperIdProfile,
  downloadDeveloperIdProfile,
  driveAppIdentifierRegistration,
  driveDeveloperIdProfileCreation,
  readAppIdentifierState,
  readAppIdentifierTeam,
  readProfileListState,
} from './developer-id-profile-client.mts'
import {
  decideDeveloperIdProfilePlan,
  renderDeveloperIdProfilePlan,
} from './developer-id-profile-plan.mts'
import {
  getDeveloperIdIdentityLabel,
  getDeveloperIdTeamId,
} from './identity.mts'
import { findCodesigningIdentity } from './keychain-csr.mts'

import type { BrowseTask } from '../../browser/browse/task.mts'
import { browseHandoffContinued } from '../../browser/browse/task.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { DeveloperIdProfileConfig } from './developer-id-profile-config.mts'
import type {
  DeveloperIdProfileSnapshot,
  InspectedDeveloperIdProfile,
} from './developer-id-profile-file.mts'

export const PROFILE_RUN_DIR = path.join(RUN_DIR, 'profiles')

export interface DeveloperIdProfileCliArgs {
  drive: boolean
  inputPath?: string | undefined
  mode: 'create' | 'export-secret' | 'status' | 'validate'
  outputPath?: string | undefined
  replace: boolean
}

const USAGE =
  'Usage: developer-id-profile.mts status|create|validate|export-secret ' +
  '[--drive] [--replace] [--input <path>] [--output <path>]'

const MODES: ReadonlyArray<DeveloperIdProfileCliArgs['mode']> = [
  'create',
  'export-secret',
  'status',
  'validate',
]

function parseProfileOptions(argv: readonly string[]) {
  return parseNodeArgs({
    allowPositionals: true,
    args: [...argv],
    options: {
      drive: { type: 'boolean' },
      input: { type: 'string' },
      output: { type: 'string' },
      replace: { type: 'boolean' },
    },
    strict: true,
  })
}

export function parseDeveloperIdProfileArgs(
  argv: readonly string[],
): DeveloperIdProfileCliArgs {
  let parsed: ReturnType<typeof parseProfileOptions>
  try {
    parsed = parseProfileOptions(argv)
  } catch {
    logger.fail(USAGE)
    abortScript(1)
  }
  const [modeValue, ...extraPositionals] = parsed.positionals
  const mode = modeValue as DeveloperIdProfileCliArgs['mode'] | undefined
  if (!mode || !MODES.includes(mode)) {
    logger.fail(USAGE)
    abortScript(1)
  }
  const drive = parsed.values['drive'] ?? false
  const inputPath = parsed.values['input']
  const outputPath = parsed.values['output']
  const replace = parsed.values['replace'] ?? false
  if (
    extraPositionals.length > 0 ||
    ((mode === 'export-secret' || mode === 'validate') && !inputPath) ||
    ((drive || replace) && mode !== 'create') ||
    (replace && !drive)
  ) {
    logger.fail(USAGE)
    abortScript(1)
  }
  return { drive, inputPath, mode, outputPath, replace }
}

async function readSigningIdentity(): Promise<{
  fingerprint: string
  label: string
}> {
  const label = getDeveloperIdIdentityLabel()
  const state = await findCodesigningIdentity({ cwd: rootPath, label })
  const fingerprint = state.hasValidIdentity
    ? parseSigningIdentityHash(state.stdout, label)
    : undefined
  if (!fingerprint) {
    throw new Error(
      'Developer ID profile automation requires one valid signing identity. Where: the login keychain. Saw no unique matching identity; wanted one Developer ID Application identity. Fix: run pnpm run apple:cert status and repair the identity.',
    )
  }
  return { fingerprint, label }
}

async function ensurePortalTeam(
  task: BrowseTask,
  bundleIdentifier: string,
): Promise<void> {
  const expected = getDeveloperIdTeamId()
  const initial = await readAppIdentifierTeam(task, bundleIdentifier)
  let selected = initial.teamId
  if (initial.state === 'signed-out') {
    const handoff = await task.handoff(
      'Complete Apple Developer sign-in, Touch ID, and two-factor verification, then return to the identifiers list. Vowen will not read or submit credentials.',
      15 * 60_000,
    )
    if (!browseHandoffContinued(handoff)) {
      throw new Error(
        'Apple profile automation requires sign-in. Where: the Apple Developer task window. Saw an incomplete attended sign-in; wanted the configured Apple team. Fix: sign in and retry.',
      )
    }
    ;({ teamId: selected } = await readAppIdentifierTeam(
      task,
      bundleIdentifier,
    ))
  }
  if (selected !== expected) {
    const handoff = await task.handoff(
      `Use the Apple Developer account switcher to select team ${expected}, then continue.`,
    )
    if (browseHandoffContinued(handoff)) {
      selected = (await readAppIdentifierTeam(task, bundleIdentifier)).teamId
    }
  }
  if (selected !== expected) {
    throw new Error(
      'Apple profile automation selected the wrong team. Where: the developer portal team switcher. Saw a missing or different team; wanted the configured APPLE_TEAM_ID. Fix: grant this Apple ID access to the configured team and retry.',
    )
  }
}

function profileDownloadPath(config: DeveloperIdProfileConfig, suffix: string) {
  return path.join(
    PROFILE_RUN_DIR,
    `${config.repoName}-${suffix}.provisionprofile`,
  )
}

async function inspectDownloadedProfile(config: {
  expected: DeveloperIdProfileConfig
  fingerprint: string
  inputPath: string
}): Promise<InspectedDeveloperIdProfile> {
  return inspectDeveloperIdProfile({
    expected: config.expected,
    identityFingerprint: config.fingerprint,
    inputPath: config.inputPath,
    teamId: getDeveloperIdTeamId(),
  })
}

function logProfileSummary(inspected: InspectedDeveloperIdProfile): void {
  const { summary } = inspected
  logger.log(`profile: ${summary.name}`)
  logger.log(`app id: ${summary.teamId}.${summary.bundleIdentifier}`)
  logger.log(`expires: ${summary.expiresAt.toISOString()}`)
  logger.log(`uuid: ${summary.uuid}`)
  logger.log(`sha256: ${summary.sha256}`)
}

async function readPortalProfile(config: {
  expected: DeveloperIdProfileConfig
  fingerprint: string
  task: BrowseTask
}): Promise<{
  inspected?: InspectedDeveloperIdProfile | undefined
  snapshot?: DeveloperIdProfileSnapshot | undefined
  state:
    | 'absent'
    | 'ambiguous'
    | 'inspection-error'
    | 'invalid'
    | 'invalid-content'
    | 'ready'
    | 'unreadable'
}> {
  const state = await readProfileListState(
    config.task,
    config.expected.profileName,
  )
  if (state === 'absent' || state === 'ambiguous') {
    return { state }
  }
  if (state !== 'present') {
    return { state: 'unreadable' }
  }
  const inputPath = profileDownloadPath(config.expected, 'current')
  await downloadDeveloperIdProfile(config.task, {
    downloadPath: inputPath,
    profileName: config.expected.profileName,
  })
  try {
    return {
      inspected: await inspectDownloadedProfile({
        expected: config.expected,
        fingerprint: config.fingerprint,
        inputPath,
      }),
      state: 'ready',
    }
  } catch (error) {
    if (!(error instanceof DeveloperIdProfileValidationError)) {
      return { state: 'inspection-error' }
    }
    return error.snapshot
      ? { snapshot: error.snapshot, state: 'invalid' }
      : { state: 'invalid-content' }
  }
}

async function verifyReplacementSnapshot(config: {
  expected: DeveloperIdProfileConfig
  fingerprint: string
  task: BrowseTask
  snapshot: DeveloperIdProfileSnapshot
}): Promise<void> {
  const inputPath = profileDownloadPath(config.expected, 'replace-check')
  await downloadDeveloperIdProfile(config.task, {
    downloadPath: inputPath,
    profileName: config.expected.profileName,
  })
  let validationError: unknown
  try {
    await inspectDownloadedProfile({
      expected: config.expected,
      fingerprint: config.fingerprint,
      inputPath,
    })
  } catch (error) {
    validationError = error
  }
  if (
    !(validationError instanceof DeveloperIdProfileValidationError) ||
    validationError.snapshot?.uuid !== config.snapshot.uuid ||
    validationError.snapshot.sha256 !== config.snapshot.sha256
  ) {
    throw new Error(
      'Profile replacement refused. Where: the final pre-delete profile download. Saw content that changed or could not be validated; wanted the same mismatched UUID and SHA-256 observed by the plan. Fix: rerun status and review the current profile before requesting replacement again.',
    )
  }
}

export async function runDeveloperIdProfileStatus(): Promise<number> {
  const expected = readDeveloperIdProfileConfig(rootPath)
  const identity = await readSigningIdentity()
  const session = await openAppleSession()
  try {
    await ensurePortalTeam(session, expected.bundleIdentifier)
    const appIdentifier = await readAppIdentifierState(
      session,
      expected.bundleIdentifier,
    )
    const profile = await readPortalProfile({
      expected,
      fingerprint: identity.fingerprint,
      task: session,
    })
    logger.log(`app id: ${appIdentifier}`)
    logger.log(`provisioning profile: ${profile.state}`)
    if (profile.inspected) {
      logProfileSummary(profile.inspected)
    }
    return appIdentifier === 'ready' && profile.state === 'ready' ? 0 : 1
  } finally {
    await session.close()
  }
}

export async function runDeveloperIdProfileCreate(config: {
  drive: boolean
  replace: boolean
}): Promise<number> {
  const expected = readDeveloperIdProfileConfig(rootPath)
  const identity = await readSigningIdentity()
  const session = await openAppleSession()
  try {
    await ensurePortalTeam(session, expected.bundleIdentifier)
    const appIdentifierRead = await readAppIdentifierState(
      session,
      expected.bundleIdentifier,
    )
    const appIdentifier =
      appIdentifierRead === 'signed-out' ? 'unreadable' : appIdentifierRead
    const profile = await readPortalProfile({
      expected,
      fingerprint: identity.fingerprint,
      task: session,
    })
    const decision = decideDeveloperIdProfilePlan({
      appIdentifier,
      hasSigningIdentity: true,
      profile: profile.state,
      replace: config.replace,
    })
    logger.log(renderDeveloperIdProfilePlan(decision))
    if (decision.kind === 'refuse') {
      return 1
    }
    if (decision.kind === 'reuse') {
      return 0
    }
    if (!config.drive) {
      return 0
    }
    if (decision.registerAppId) {
      await driveAppIdentifierRegistration(session, {
        bundleIdentifier: expected.bundleIdentifier,
        description: expected.appIdDescription,
      })
    }
    if (
      (await readAppIdentifierState(session, expected.bundleIdentifier)) !==
      'ready'
    ) {
      throw new Error(
        'App ID verification failed. Where: the Apple identifier list after registration. Saw no unique exact App ID; wanted the configured bundle identifier. Fix: inspect the captured portal state and retry.',
      )
    }
    if (decision.kind === 'replace') {
      if (!profile.snapshot) {
        throw new Error(
          'Profile replacement refused. Where: the planned portal profile. Saw no validated UUID and SHA-256 snapshot; wanted immutable evidence for the mismatched profile. Fix: rerun status and request replacement only after a validated mismatch.',
        )
      }
      await verifyReplacementSnapshot({
        expected,
        fingerprint: identity.fingerprint,
        task: session,
        snapshot: profile.snapshot,
      })
      await deleteDeveloperIdProfile(session, expected.profileName)
      if (
        (await readProfileListState(session, expected.profileName)) !== 'absent'
      ) {
        throw new Error('The profile deletion reread did not confirm absence.')
      }
    }
    await driveDeveloperIdProfileCreation(session, {
      bundleIdentifier: expected.bundleIdentifier,
      certificateLabel: identity.label,
      downloadPath: profileDownloadPath(expected, 'generated'),
      profileName: expected.profileName,
    })
    const rereadPath = profileDownloadPath(expected, 'verified')
    await downloadDeveloperIdProfile(session, {
      downloadPath: rereadPath,
      profileName: expected.profileName,
    })
    const inspected = await inspectDownloadedProfile({
      expected,
      fingerprint: identity.fingerprint,
      inputPath: rereadPath,
    })
    const outputPath = path.join(
      PROFILE_RUN_DIR,
      `${expected.repoName}-${DEVELOPER_ID_PROFILE_SECRET}.base64`,
    )
    await exportDeveloperIdProfileSecret({ inspected, outputPath })
    logProfileSummary(inspected)
    logger.success(`Validated profile secret exported to ${outputPath}.`)
    return 0
  } catch (error) {
    throw new Error(
      'Apple profile drive failed. Where: the bounded developer portal task. Saw an unexpected or unverifiable state; wanted an exact final reread. Fix: inspect the task window and retry after the portal state is stable.',
      { cause: error },
    )
  } finally {
    await session.close()
  }
}

async function runOfflineMode(
  args: DeveloperIdProfileCliArgs,
): Promise<number> {
  const expected = readDeveloperIdProfileConfig(rootPath)
  const identity = await readSigningIdentity()
  const inputPath = path.resolve(args.inputPath!)
  if (!existsSync(inputPath)) {
    throw new Error('The provisioning profile input does not exist.')
  }
  const inspected = await inspectDownloadedProfile({
    expected,
    fingerprint: identity.fingerprint,
    inputPath,
  })
  logProfileSummary(inspected)
  if (args.mode === 'export-secret') {
    const outputPath = path.resolve(
      args.outputPath ??
        path.join(
          os.homedir(),
          '.vowen',
          'apple-developer-id-runs',
          'profiles',
          `${expected.repoName}-${DEVELOPER_ID_PROFILE_SECRET}.base64`,
        ),
    )
    await exportDeveloperIdProfileSecret({ inspected, outputPath })
    logger.success(`Validated profile secret exported to ${outputPath}.`)
  }
  return 0
}

export async function main(): Promise<void> {
  const args = parseDeveloperIdProfileArgs(getScriptArgs())
  process.exitCode =
    args.mode === 'status'
      ? await runDeveloperIdProfileStatus()
      : args.mode === 'create'
        ? await runDeveloperIdProfileCreate({
            drive: args.drive,
            replace: args.replace,
          })
        : await runOfflineMode(args)
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'reads, creates, validates, and safely exports a configured Developer ID provisioning profile',
  help: `${USAGE}

  create is dry-run by default. --drive performs exact portal mutations.
  --replace is valid only with create --drive and removes one invalid exact-name profile.
  validate and export-secret require --input <file.provisionprofile>.
  Output contains profile metadata and paths only. Profile bytes are never printed.
  Remote GitHub secret installation remains an attended setup step.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
