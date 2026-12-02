import { getEnvValue } from '../../../../paths/runtime.mts'
import { spawn } from '../../../../process/child-process.mts'

let tokenRead: Promise<string | undefined> | undefined

export function clearReleaseChecksumGithubTokenCache(): void {
  tokenRead = undefined
}

async function tokenFromGitConfig(): Promise<string | undefined> {
  try {
    const result = await spawn('git', ['config', 'github.token'], {
      stdio: 'pipe',
    })
    return result.code === 0 ? result.stdout.trim() || undefined : undefined
  } catch {
    return undefined
  }
}

async function tokenFromGhCli(): Promise<string | undefined> {
  try {
    const result = await spawn('gh', ['auth', 'token'], { stdio: 'pipe' })
    return result.code === 0 ? result.stdout.trim() || undefined : undefined
  } catch {
    return undefined
  }
}

export async function resolveReleaseChecksumGithubToken(): Promise<
  string | undefined
> {
  tokenRead ??= (async () => {
    const environmentToken =
      getEnvValue('GITHUB_TOKEN') || getEnvValue('GH_TOKEN')
    return (
      environmentToken ||
      (await tokenFromGitConfig()) ||
      (await tokenFromGhCli())
    )
  })()
  return await tokenRead
}

export async function getReleaseChecksumGithubHeaders(
  extra: Record<string, string> = {},
  resolveToken = resolveReleaseChecksumGithubToken,
): Promise<Record<string, string>> {
  const token = await resolveToken()
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  }
}
