import { resolveGhToken } from '../auth/gh/token-library.mts'

/**
 * Synchronous environment token lookup retained for install tooling.
 */
export function getGitHubToken(): string | undefined {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined
}

export async function resolveGitHubToken(): Promise<string | undefined> {
  return (await resolveGhToken())?.token
}

/**
 * The `Authorization` header value for `token`, or undefined when there is no
 * token. Kept next to the resolver so every caller spells the scheme the same
 * way.
 */
export function githubAuthHeader(
  token: string | undefined,
): string | undefined {
  return token ? `Authorization: Bearer ${token}` : undefined
}
