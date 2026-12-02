import { promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeDelete } from '../../fs/safe.mts'

import { browseHandoffContinued } from '../../browser/browse/task.mts'
import type { BrowseTask } from '../../browser/browse/task.mts'
import { PROFILE_INPUT_MAX_BYTES } from './developer-id-profile-file.mts'
import { getDeveloperIdTeamId } from './identity.mts'

export const IDENTIFIERS_LIST_URL =
  'https://developer.apple.com/account/resources/identifiers/list'
export const IDENTIFIERS_ADD_URL =
  'https://developer.apple.com/account/resources/identifiers/add/bundleId'
export const PROFILES_LIST_URL =
  'https://developer.apple.com/account/resources/profiles/list'
export const PROFILES_ADD_URL =
  'https://developer.apple.com/account/resources/profiles/add'
export const DEVELOPER_ID_PROFILE_TYPE_LABEL = 'Developer ID'

type AppleProfileAction = 'apple.app-identifier.read' | 'apple.profile.read'

export type AppIdentifierReadState =
  | 'absent'
  | 'ambiguous'
  | 'ready'
  | 'signed-out'
  | 'unreadable'

export type ProfileListReadState =
  | 'absent'
  | 'ambiguous'
  | 'present'
  | 'signed-out'
  | 'unreadable'

export function getIdentifiersListUrl(): string {
  return `${IDENTIFIERS_LIST_URL}?teamId=${getDeveloperIdTeamId()}`
}

export function getIdentifiersAddUrl(): string {
  return `${IDENTIFIERS_ADD_URL}?teamId=${getDeveloperIdTeamId()}`
}

export function getProfilesListUrl(): string {
  return `${PROFILES_LIST_URL}?teamId=${getDeveloperIdTeamId()}`
}

export function getProfilesAddUrl(): string {
  return `${PROFILES_ADD_URL}?teamId=${getDeveloperIdTeamId()}`
}

async function profileAction(
  task: BrowseTask,
  action: AppleProfileAction,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const url =
    action === 'apple.app-identifier.read'
      ? getIdentifiersListUrl()
      : getProfilesListUrl()
  await task.navigate(url)
  return await task.call<Record<string, unknown>>('eval', {
    expression: `arg => {
      if (location.origin !== arg.origin || location.pathname !== arg.pathname) return { state: 'unreadable', teamId: '' };
      const text = document.body?.innerText || '';
      const teamId = / - (?<teamId>[0-9A-Z]{10})\\b/.exec(text)?.groups?.teamId || '';
      if (!text.includes(arg.heading)) return { state: /sign in|account holder/i.test(text) ? 'signed-out' : 'unreadable', teamId };
      const matches = [...document.querySelectorAll('a')].filter(link => (link.textContent || '').trim() === arg.name);
      return { state: matches.length === 0 ? 'absent' : matches.length === 1 ? arg.presentState : 'ambiguous', teamId };
    }`,
    arg: {
      origin: 'https://developer.apple.com',
      pathname:
        action === 'apple.app-identifier.read'
          ? '/account/resources/identifiers/list'
          : '/account/resources/profiles/list',
      heading:
        action === 'apple.app-identifier.read' ? 'Identifiers' : 'Profiles',
      name:
        action === 'apple.app-identifier.read'
          ? String(input['bundleIdentifier'] ?? '')
          : String(input['profileName'] ?? ''),
      presentState:
        action === 'apple.app-identifier.read' ? 'ready' : 'present',
    },
  })
}

async function handoffAppleChange(
  task: BrowseTask,
  instruction: string,
): Promise<void> {
  const result = await task.handoff(instruction, 15 * 60_000)
  if (!browseHandoffContinued(result)) {
    throw new Error('Apple Developer portal handoff did not complete.')
  }
}

function readTeamId(result: Record<string, unknown>): string {
  return typeof result['teamId'] === 'string' ? result['teamId'] : ''
}

function appIdentifierState(
  result: Record<string, unknown>,
): AppIdentifierReadState {
  const state = result['state']
  return ['absent', 'ambiguous', 'ready', 'signed-out', 'unreadable'].includes(
    String(state),
  )
    ? (state as AppIdentifierReadState)
    : 'unreadable'
}

function profileListState(
  result: Record<string, unknown>,
): ProfileListReadState {
  const state = result['state']
  return [
    'absent',
    'ambiguous',
    'present',
    'signed-out',
    'unreadable',
  ].includes(String(state))
    ? (state as ProfileListReadState)
    : 'unreadable'
}

export async function readAppIdentifierState(
  task: BrowseTask,
  bundleIdentifier: string,
): Promise<AppIdentifierReadState> {
  return appIdentifierState(
    await profileAction(task, 'apple.app-identifier.read', {
      bundleIdentifier,
      teamId: getDeveloperIdTeamId(),
    }),
  )
}

export async function readProfileListState(
  task: BrowseTask,
  profileName: string,
): Promise<ProfileListReadState> {
  return profileListState(
    await profileAction(task, 'apple.profile.read', {
      profileName,
      teamId: getDeveloperIdTeamId(),
    }),
  )
}

export async function readAppIdentifierTeam(
  task: BrowseTask,
  bundleIdentifier: string,
): Promise<{ state: AppIdentifierReadState; teamId: string }> {
  const result = await profileAction(task, 'apple.app-identifier.read', {
    bundleIdentifier,
    teamId: getDeveloperIdTeamId(),
  })
  return { state: appIdentifierState(result), teamId: readTeamId(result) }
}

export async function driveAppIdentifierRegistration(
  task: BrowseTask,
  config: { bundleIdentifier: string; description: string },
): Promise<void> {
  await task.navigate(getIdentifiersAddUrl())
  await handoffAppleChange(
    task,
    `Register App ID ${config.bundleIdentifier} for team ${getDeveloperIdTeamId()}. Use description “${config.description}”, Explicit App ID, and finish registration. Vowen will verify the exact App ID afterward.`,
  )
  const result = await profileAction(task, 'apple.app-identifier.read', {
    bundleIdentifier: config.bundleIdentifier,
    teamId: getDeveloperIdTeamId(),
  })
  if (
    appIdentifierState(result) !== 'ready' ||
    readTeamId(result) !== getDeveloperIdTeamId()
  ) {
    throw new Error(
      'App ID registration failed. Where: the Apple identifier list reread. Saw no unique exact App ID on the configured team; wanted the registered explicit App ID. Fix: finish registration in Chrome and retry.',
    )
  }
}

function parseProfileDownload(result: Record<string, unknown>): {
  expectedBytes: number
  source: string
} {
  const expectedBytes = result['bytes']
  const source = result['downloadPath']
  if (
    typeof expectedBytes !== 'number' ||
    !Number.isSafeInteger(expectedBytes) ||
    expectedBytes < 32 ||
    expectedBytes > PROFILE_INPUT_MAX_BYTES ||
    typeof source !== 'string' ||
    !path.isAbsolute(source)
  ) {
    throw new Error(
      'Apple profile download returned invalid metadata. Where: the selected local file. Saw a missing path or invalid byte count; wanted one bounded profile file. Fix: download the profile from Chrome and retry.',
    )
  }
  return { expectedBytes, source }
}

export async function saveDeveloperIdProfileDownload(
  result: Record<string, unknown>,
  outputPath: string,
): Promise<string> {
  const { expectedBytes, source } = parseProfileDownload(result)
  // Preserve symlink metadata for rejection.
  // oxlint-disable-next-line vowen/prefer-exists-sync -- metadata required
  const stat = await fs.lstat(source)
  const currentUid = process.getuid?.()
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size !== expectedBytes ||
    (currentUid !== undefined && stat.uid !== currentUid) ||
    (stat.mode & 0o022) !== 0 ||
    path.extname(source).toLowerCase() !== '.provisionprofile'
  ) {
    throw new Error(
      `Apple profile download refused. Where: ${source}. Saw unsafe metadata or bytes; wanted an owner-controlled .provisionprofile under ${PROFILE_INPUT_MAX_BYTES} bytes matching the completed download. Fix: remove the file and retry.`,
    )
  }
  const destination = path.resolve(outputPath)
  await fs.mkdir(path.dirname(destination), { mode: 0o700, recursive: true })
  await fs.copyFile(source, destination)
  await fs.chmod(destination, 0o600)
  if (path.resolve(source) !== destination) {
    await safeDelete(source)
  }
  return destination
}

export async function driveDeveloperIdProfileCreation(
  task: BrowseTask,
  config: {
    bundleIdentifier: string
    certificateLabel: string
    downloadPath: string
    profileName: string
  },
): Promise<string> {
  await task.navigate(getProfilesAddUrl())
  await handoffAppleChange(
    task,
    `Create the Developer ID profile “${config.profileName}” for ${config.bundleIdentifier} on team ${getDeveloperIdTeamId()}, using signing identity “${config.certificateLabel}”. Download it to ${config.downloadPath}; Vowen will validate the file after you continue.`,
  )
  const result = await profileAction(task, 'apple.profile.read', {
    profileName: config.profileName,
    teamId: getDeveloperIdTeamId(),
  })
  if (
    profileListState(result) !== 'present' ||
    readTeamId(result) !== getDeveloperIdTeamId()
  ) {
    throw new Error(
      'Profile creation failed. Where: the Apple profile list reread. Saw no unique exact profile on the configured team; wanted the generated profile. Fix: inspect the task window and retry.',
    )
  }
  return await saveLocalProfile(config.downloadPath)
}

export async function downloadDeveloperIdProfile(
  task: BrowseTask,
  config: { downloadPath: string; profileName: string },
): Promise<string> {
  await task.navigate(getProfilesListUrl())
  await handoffAppleChange(
    task,
    `Open the exact Developer ID profile “${config.profileName}” on team ${getDeveloperIdTeamId()}, download it to ${config.downloadPath}, then continue. Vowen will validate the local file.`,
  )
  const result = await profileAction(task, 'apple.profile.read', {
    profileName: config.profileName,
    teamId: getDeveloperIdTeamId(),
  })
  if (
    profileListState(result) !== 'present' ||
    readTeamId(result) !== getDeveloperIdTeamId()
  ) {
    throw new Error(
      'Profile download failed. Where: the Apple profile list. Saw no unique exact profile on the configured team; wanted one exact downloadable profile. Fix: reconcile duplicate profiles and retry.',
    )
  }
  return await saveLocalProfile(config.downloadPath)
}

export async function deleteDeveloperIdProfile(
  task: BrowseTask,
  profileName: string,
): Promise<void> {
  await task.navigate(getProfilesListUrl())
  await handoffAppleChange(
    task,
    `Delete the exact Developer ID profile “${profileName}” on team ${getDeveloperIdTeamId()} only if this replacement was approved. Vowen will verify that it is absent afterward.`,
  )
  const result = await profileAction(task, 'apple.profile.read', {
    profileName,
    teamId: getDeveloperIdTeamId(),
  })
  if (
    profileListState(result) !== 'absent' ||
    readTeamId(result) !== getDeveloperIdTeamId()
  ) {
    throw new Error(
      'Profile deletion failed. Where: the Apple profile list reread. Saw the exact profile remain or an unreadable team; wanted confirmed absence. Fix: inspect the task window and retry.',
    )
  }
}

async function saveLocalProfile(inputPath: string): Promise<string> {
  const absolutePath = path.resolve(inputPath)
  // Preserve symlink metadata for rejection.
  // oxlint-disable-next-line vowen/prefer-exists-sync -- metadata required
  const stat = await fs.lstat(absolutePath)
  const uid = process.getuid?.()
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size < 32 ||
    stat.size > PROFILE_INPUT_MAX_BYTES ||
    (uid !== undefined && stat.uid !== uid) ||
    (stat.mode & 0o022) !== 0 ||
    path.extname(absolutePath).toLowerCase() !== '.provisionprofile'
  ) {
    throw new Error(`Apple profile file is unsafe or invalid: ${absolutePath}`)
  }
  await fs.chmod(absolutePath, 0o600)
  return absolutePath
}
