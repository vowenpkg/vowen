/**
 * @file Canonical private GitHub Actions credentials.
 */

import ciCredentials from './secrets.json' with { type: 'json' }
import ciVariables from './variables.json' with { type: 'json' }

export const CI_CREDENTIAL_ORGANIZATION = ciCredentials.organization
export const CI_SECRET_CREDENTIALS = ciCredentials.secrets
export const CI_VARIABLE_FALLBACK_NAMES: readonly string[] = [
  'APPLE_ID',
  'APPLE_TEAM_ID',
  'VOWEN_ACTIONS_CLIENT_ID',
  'VOWEN_PR_APP_ID',
  'VOWEN_PR_CLIENT_ID',
  'VOWEN_RELEASE_APP_ID',
  'VOWEN_RELEASE_CLIENT_ID',
]
export const CI_SECRET_ONLY_CREDENTIALS = CI_SECRET_CREDENTIALS.filter(
  credential => !CI_VARIABLE_FALLBACK_NAMES.includes(credential.name),
)
export const CI_SECRET_ONLY_NAMES: readonly string[] =
  CI_SECRET_ONLY_CREDENTIALS.map(credential => credential.name)
export const CI_SECRET_NAMES: readonly string[] = [
  ...new Set([
    ...CI_SECRET_CREDENTIALS.map(credential => credential.name),
    ...CI_VARIABLE_FALLBACK_NAMES,
  ]),
].toSorted()
export const CI_VARIABLE_VALUES: Readonly<Record<string, string>> = ciVariables
export const CI_VARIABLE_NAMES: readonly string[] = [
  ...new Set([
    ...Object.keys(CI_VARIABLE_VALUES),
    ...CI_VARIABLE_FALLBACK_NAMES,
  ]),
].toSorted()
