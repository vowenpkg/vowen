import { getEnvValue } from '@fleet/lib-stable/env/rewire'

import { DEVELOPER_ID_ORG_NAME } from './developer-id-plan.mts'

export function getDeveloperIdTeamId(): string {
  const value = getEnvValue('APPLE_TEAM_ID')?.trim()
  if (!value || !/^[A-Z0-9]{10}$/u.test(value)) {
    throw new Error(
      'Apple signing configuration is unavailable. APPLE_TEAM_ID must contain a valid team identifier. Configure the secret through 1Password and retry.',
    )
  }
  return value
}

export function validateDeveloperIdSubjectEmail(
  value: string | undefined,
): string {
  if (
    !value ||
    value.length > 254 ||
    !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u.test(value)
  ) {
    throw new Error(
      'Apple certificate configuration is unavailable. APPLE_ID must contain an email address for the CSR. Configure the secret through 1Password and retry.',
    )
  }
  return value
}

export function getDeveloperIdSubjectEmail(): string {
  return validateDeveloperIdSubjectEmail(getEnvValue('APPLE_ID')?.trim())
}

export function getDeveloperIdIdentityLabel(): string {
  return `Developer ID Application: ${DEVELOPER_ID_ORG_NAME} (${getDeveloperIdTeamId()})`
}
