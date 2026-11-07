import { httpJson } from '@fleet/lib-stable/http-request'
import type { GitHubConfigRow } from './trusted-publisher.mts'

export const TRUSTPUB_GITHUB_CONFIGS_URL =
  'https://crates.io/api/v1/trusted_publishing/github_configs'
export const CRATES_TRUSTED_PUBLISHER_TIMEOUT_MS = 20_000

export function cratesTrustedPublisherHeaders(
  token: string,
): Record<string, string> {
  return Object.assign(Object.create(null) as Record<string, string>, {
    accept: 'application/json',
    authorization: token,
    'user-agent':
      'keel-publish (github.com/example-org/vowen)',
  })
}

export async function fetchCratesGitHubConfigs(
  crate: string,
  token: string,
): Promise<GitHubConfigRow[]> {
  const json = await httpJson<{
    github_configs?: GitHubConfigRow[] | undefined
  }>(`${TRUSTPUB_GITHUB_CONFIGS_URL}?crate=${encodeURIComponent(crate)}`, {
    headers: cratesTrustedPublisherHeaders(token),
    timeout: CRATES_TRUSTED_PUBLISHER_TIMEOUT_MS,
    followRedirects: false,
  })
  return Array.isArray(json.github_configs) ? json.github_configs : []
}
