import { getEnvValue } from './rewire.mts'

export function getGhToken(): string | undefined {
  return getEnvValue('GH_TOKEN')
}

export function getGithubApiUrl(): string | undefined {
  return getEnvValue('GITHUB_API_URL')
}

export function getGithubBaseRef(): string | undefined {
  return getEnvValue('GITHUB_BASE_REF')
}

export function getGithubRefName(): string | undefined {
  return getEnvValue('GITHUB_REF_NAME')
}

export function getGithubRefType(): string | undefined {
  return getEnvValue('GITHUB_REF_TYPE')
}

export function getGithubRepository(): string | undefined {
  return getEnvValue('GITHUB_REPOSITORY')
}

export function getGithubServerUrl(): string | undefined {
  return getEnvValue('GITHUB_SERVER_URL')
}

export function getGithubToken(): string | undefined {
  return getEnvValue('GITHUB_TOKEN')
}
