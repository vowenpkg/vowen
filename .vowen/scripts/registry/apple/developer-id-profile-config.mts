import { Value } from '@sinclair/typebox/value'

import { loadVowenConfig } from '../../paths.mts'
import { VowenConfigSchema } from '../../vowen-schema.mts'

export const DEVELOPER_ID_PROFILE_SECRET =
  'APPLE_DEVELOPER_ID_PROVISIONING_PROFILE'

export interface DeveloperIdProfileConfig {
  appIdDescription: string
  bundleIdentifier: string
  keychainAccessGroupSuffixes: readonly string[]
  profileName: string
  repoName: string
}

export function parseDeveloperIdProfileConfig(
  value: unknown,
): DeveloperIdProfileConfig {
  if (!Value.Check(VowenConfigSchema, value)) {
    throw new Error(
      'Apple profile configuration is invalid. Where: .config/repo/vowen.json. Saw schema-invalid input; wanted a valid apple.developerIdProfile block. Fix: correct the member config and retry.',
    )
  }
  const config = value as {
    apple?:
      | {
          developerIdProfile?:
            | {
                bundleIdentifier: string
                keychainAccessGroupSuffixes?: string[] | undefined
              }
            | undefined
        }
      | undefined
    repoName: string
  }
  const profile = config.apple?.developerIdProfile
  if (!profile) {
    throw new Error(
      'Apple profile configuration is unavailable. Where: .config/repo/vowen.json. Saw no apple.developerIdProfile block; wanted an explicit bundle identifier. Fix: declare the profile configuration and retry.',
    )
  }
  return {
    appIdDescription: config.repoName,
    bundleIdentifier: profile.bundleIdentifier,
    keychainAccessGroupSuffixes: profile.keychainAccessGroupSuffixes ?? [
      profile.bundleIdentifier,
    ],
    profileName: `${config.repoName} Developer ID`,
    repoName: config.repoName,
  }
}

export function readDeveloperIdProfileConfig(
  repoRoot: string,
): DeveloperIdProfileConfig {
  const loaded = loadVowenConfig(repoRoot)
  if (!loaded) {
    throw new Error(
      'Apple profile configuration is unavailable. Where: .config/repo/vowen.json. Saw no readable config; wanted an explicit apple.developerIdProfile block. Fix: add or repair the member config and retry.',
    )
  }
  return parseDeveloperIdProfileConfig(loaded.value)
}
