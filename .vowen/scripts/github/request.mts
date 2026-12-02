import { resolveGitHubToken } from './token.mts'

export interface GitHubRequestOptions extends RequestInit {
  token?: string | undefined
  timeout?: number | undefined
}

async function parseResponse<T>(url: string, response: Response): Promise<T> {
  const body = await response.text()
  if (!response.ok) {
    throw new Error(
      `GitHub API error ${response.status}: ${response.statusText}`,
    )
  }
  if (body.length === 0) {
    throw new Error(`GitHub API returned HTTP 200 with empty body: ${url}`)
  }
  try {
    return JSON.parse(body) as T
  } catch (error) {
    throw new Error(
      `Failed to parse GitHub API response: ${error instanceof Error ? error.message : String(error)}\nURL: ${url}\nResponse may be malformed or incomplete.`,
      { cause: error },
    )
  }
}

export async function fetchGitHub<T = unknown>(
  url: string,
  options: GitHubRequestOptions = {},
): Promise<T> {
  const token = options.token ?? (await resolveGitHubToken())
  const headers = new Headers(options.headers)
  if (!headers.has('accept')) {
    headers.set('Accept', 'application/vnd.github.v3+json')
  }
  if (!headers.has('user-agent')) {
    headers.set('User-Agent', 'vowen-packages-github-client')
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }
  const { timeout, ...init } = options
  const controller = timeout === undefined ? undefined : new AbortController()
  const timer = controller && setTimeout(() => controller.abort(), timeout)
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers,
      signal: controller?.signal ?? init.signal,
    })
  } catch (error) {
    throw new Error(
      `GitHub API request failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
  return await parseResponse<T>(url, response)
}
