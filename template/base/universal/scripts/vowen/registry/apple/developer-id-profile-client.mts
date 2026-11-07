import { promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeDelete } from '@fleet/lib-stable/fs/safe'

import type { BrowserTask } from '../../ai/browser/bridge.mts'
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

type AppleProfileAction =
  | 'apple.app-identifier.read'
  | 'apple.app-identifier.register'
  | 'apple.profile.create'
  | 'apple.profile.delete'
  | 'apple.profile.download'
  | 'apple.profile.read'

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
  task: BrowserTask,
  action: AppleProfileAction,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const run = task.action as unknown as (
    action: AppleProfileAction,
    input: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>
  return run(action, input)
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
  task: BrowserTask,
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
  task: BrowserTask,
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
  task: BrowserTask,
  bundleIdentifier: string,
): Promise<{ state: AppIdentifierReadState; teamId: string }> {
  const result = await profileAction(task, 'apple.app-identifier.read', {
    bundleIdentifier,
    teamId: getDeveloperIdTeamId(),
  })
  return { state: appIdentifierState(result), teamId: readTeamId(result) }
}

export async function driveAppIdentifierRegistration(
  task: BrowserTask,
  config: { bundleIdentifier: string; description: string },
): Promise<void> {
  const result = await profileAction(task, 'apple.app-identifier.register', {
    bundleIdentifier: config.bundleIdentifier,
    description: config.description,
    teamId: getDeveloperIdTeamId(),
  })
  if (
    appIdentifierState(result) !== 'ready' ||
    readTeamId(result) !== getDeveloperIdTeamId()
  ) {
    throw new Error(
      'App ID registration failed. Where: the Apple identifier list reread. Saw no unique exact App ID on the configured team; wanted the registered explicit App ID. Fix: inspect the task window and retry.',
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
      'Apple profile download returned invalid metadata. Where: the browser bridge response. Saw a missing path or invalid byte count; wanted one bounded absolute download. Fix: remove the browser download and retry.',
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
  // oxlint-disable-next-line keel/prefer-exists-sync -- metadata required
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
  task: BrowserTask,
  config: {
    bundleIdentifier: string
    certificateLabel: string
    downloadPath: string
    profileName: string
  },
): Promise<string> {
  const result = await profileAction(task, 'apple.profile.create', {
    bundleIdentifier: config.bundleIdentifier,
    certificateLabel: config.certificateLabel,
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
  return saveDeveloperIdProfileDownload(result, config.downloadPath)
}

export async function downloadDeveloperIdProfile(
  task: BrowserTask,
  config: { downloadPath: string; profileName: string },
): Promise<string> {
  const result = await profileAction(task, 'apple.profile.download', {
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
  return saveDeveloperIdProfileDownload(result, config.downloadPath)
}

export async function deleteDeveloperIdProfile(
  task: BrowserTask,
  profileName: string,
): Promise<void> {
  const result = await profileAction(task, 'apple.profile.delete', {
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
