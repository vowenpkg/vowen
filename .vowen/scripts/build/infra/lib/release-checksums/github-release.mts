import { gunzip, brotliDecompress } from 'node:zlib'
import { promisify } from 'node:util'
import http from 'node:http'
import https from 'node:https'

import { getEnvValue } from '../../../../paths/runtime.mts'
import { getReleaseChecksumGithubHeaders } from './github-auth.mts'
import { recordReleaseChecksumGithubRateLimit } from './github-rate-limit.mts'
import { downloadReleaseChecksumAsset } from './asset-download.mts'

const gunzipAsync = promisify(gunzip)
const brotliAsync = promisify(brotliDecompress)
const retryBaseDelayValue = getEnvValue('SOCKET_GITHUB_RETRY_BASE_DELAY_MS')
const parsedRetryBaseDelay = retryBaseDelayValue
  ? Number.parseInt(retryBaseDelayValue, 10)
  : Number.NaN
const retryDelay = Number.isFinite(parsedRetryBaseDelay)
  ? parsedRetryBaseDelay || 0
  : 5000
const retryCount = 2
const githubApi = 'https://api.github.com'

export interface GithubReleaseRepository {
  owner: string
  repo: string
}

export interface GithubReleaseResponse {
  body: Buffer
  headers: http.IncomingHttpHeaders
  ok: boolean
  status: number
  statusText: string
}

export interface GithubReleaseRequestOptions {
  body?: string
  headers?: Record<string, string>
  method?: string
  timeout?: number
}

export type GithubReleaseRequester = (
  url: string,
  options?: GithubReleaseRequestOptions,
) => Promise<GithubReleaseResponse>

export interface GithubReleaseRuntime {
  request?: GithubReleaseRequester
  retryBaseDelayMs?: number
  sleep?: (milliseconds: number) => Promise<void>
}

const defaultRuntime: Required<GithubReleaseRuntime> = {
  request: requestGithubReleaseApi,
  sleep: milliseconds =>
    new Promise(resolve => setTimeout(resolve, milliseconds)),
}

function requestModule(url: URL): typeof http | typeof https {
  if (url.protocol === 'https:') {
    return https
  }
  if (url.protocol === 'http:') {
    return http
  }
  throw new Error(`Unsupported URL protocol: ${url.protocol}`)
}

async function decodeResponse(
  body: Buffer,
  encoding: string | undefined,
): Promise<Buffer> {
  if (encoding === 'gzip') {
    return await gunzipAsync(body)
  }
  if (encoding === 'br') {
    return await brotliAsync(body)
  }
  return body
}

async function requestAttempt(
  url: URL,
  options: GithubReleaseRequestOptions,
  headers: Record<string, string>,
  redirectsLeft: number,
  originalProtocol: string,
): Promise<GithubReleaseResponse> {
  const module = requestModule(url)
  const response = await new Promise<{
    body: Buffer
    headers: http.IncomingHttpHeaders
    status: number
    statusText: string
  }>((resolve, reject) => {
    const timeout = options.timeout ?? 30_000
    const request = module.request(
      {
        headers: {
          'Accept-Encoding': 'gzip, br',
          'User-Agent': 'Vowen release-checksums',
          ...headers,
        },
        hostname: url.hostname,
        method: options.method ?? 'GET',
        path: `${url.pathname}${url.search}`,
        port: url.port,
        protocol: url.protocol,
        timeout,
      },
      incoming => {
        const status = incoming.statusCode ?? 0
        const location = incoming.headers.location
        if (status >= 300 && status < 400 && location) {
          incoming.resume()
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects (exceeded maximum: 0)'))
            return
          }
          let redirected: URL
          try {
            redirected = new URL(location, url)
          } catch (error) {
            reject(error)
            return
          }
          if (
            redirected.protocol !== 'http:' &&
            redirected.protocol !== 'https:'
          ) {
            reject(new Error(`Redirect has an unsupported scheme: ${location}`))
            return
          }
          if (
            originalProtocol === 'https:' &&
            redirected.protocol !== 'https:'
          ) {
            reject(
              new Error(
                `Redirect from HTTPS to HTTP is not allowed: ${redirected}`,
              ),
            )
            return
          }
          const nextHeaders = { ...headers }
          if (url.origin !== redirected.origin) {
            for (const header of Object.keys(nextHeaders)) {
              if (
                [
                  'authorization',
                  'cookie',
                  'proxy-authenticate',
                  'proxy-authorization',
                ].includes(header.toLowerCase())
              ) {
                delete nextHeaders[header]
              }
            }
          }
          void requestAttempt(
            redirected,
            options,
            nextHeaders,
            redirectsLeft - 1,
            originalProtocol,
          ).then(resolve, reject)
          return
        }
        const chunks: Buffer[] = []
        incoming.on('data', chunk => chunks.push(Buffer.from(chunk)))
        incoming.on('error', reject)
        incoming.on('end', () => {
          void decodeResponse(
            Buffer.concat(chunks),
            incoming.headers['content-encoding'],
          )
            .catch(() => Buffer.concat(chunks))
            .then(body =>
              resolve({
                body,
                headers: incoming.headers,
                status,
                statusText: incoming.statusMessage ?? '',
              }),
            )
        })
      },
    )
    request.on('error', reject)
    request.setTimeout(timeout, () => {
      request.destroy(
        new Error(
          `${options.method ?? 'GET'} request timed out after ${timeout}ms: ${url}\n` +
            '→ Server did not respond in time.\n' +
            '→ Try: Increase timeout or check network connectivity.',
        ),
      )
    })
    if (options.body !== undefined) {
      request.write(options.body)
    }
    request.end()
  })
  return {
    ...response,
    ok: response.status >= 200 && response.status < 300,
  }
}

export async function requestGithubReleaseApi(
  url: string,
  options: GithubReleaseRequestOptions = {},
): Promise<GithubReleaseResponse> {
  const parsedUrl = new URL(url)
  const headers = await getReleaseChecksumGithubHeaders({
    'Accept-Encoding': 'gzip, br',
    'User-Agent': 'Vowen release-checksums',
    ...(options.method === 'POST'
      ? { 'Content-Type': 'application/json' }
      : {}),
    ...options.headers,
  })
  const response = await requestAttempt(
    parsedUrl,
    options,
    headers,
    5,
    parsedUrl.protocol,
  )
  recordReleaseChecksumGithubRateLimit(response.headers)
  return response
}

async function retry<T>(
  operation: () => Promise<T>,
  runtime: GithubReleaseRuntime,
): Promise<T> {
  const requestRuntime = { ...defaultRuntime, ...runtime }
  let lastError: unknown
  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      lastError = error
      if (attempt === retryCount) {
        break
      }
      await requestRuntime.sleep(
        (runtime.retryBaseDelayMs ?? retryDelay) * 2 ** attempt,
      )
    }
  }
  throw lastError
}

function responseBody(response: GithubReleaseResponse): unknown {
  return JSON.parse(response.body.toString('utf8')) as unknown
}

interface ReleaseRow {
  tag_name: string
  published_at: string
  assets: Array<{ name: string }>
}

interface ReleaseAsset {
  name: string
  browser_download_url: string
}

const releaseListQuery = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    releases(first: 100, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes {
        tagName
        publishedAt
        releaseAssets(first: 100) { nodes { name } }
      }
    }
  }
}`

const releaseAssetsQuery = `query($owner: String!, $repo: String!, $tag: String!) {
  repository(owner: $owner, name: $repo) {
    release(tagName: $tag) {
      tagName
      releaseAssets(first: 100) { nodes { name downloadUrl } }
    }
  }
}`

async function graphQl(
  owner: string,
  repo: string,
  query: string,
  extraVariables: Record<string, string> = {},
  runtime: GithubReleaseRuntime,
  operation: { tag?: string } = {},
): Promise<unknown> {
  const requestRuntime = { ...defaultRuntime, ...runtime }
  const response = await requestRuntime.request(`${githubApi}/graphql`, {
    body: JSON.stringify({
      query,
      variables: { owner, repo, ...extraVariables },
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  recordReleaseChecksumGithubRateLimit(response.headers)
  if (!response.ok) {
    throw new Error(
      operation.tag === undefined
        ? `Failed to fetch ${owner}/${repo} releases (GraphQL): ${response.status}`
        : `Failed to fetch ${owner}/${repo} release ${operation.tag} (GraphQL): ${response.status} ${response.statusText}`,
    )
  }
  let parsed: {
    data?: {
      repository?: {
        releases?: { nodes?: Array<Record<string, unknown>> }
        release?: Record<string, unknown> | null
      }
    }
    errors?: Array<{ message: string }>
  }
  try {
    parsed = responseBody(response) as typeof parsed
  } catch (cause) {
    throw new Error(
      operation.tag === undefined
        ? `Failed to parse GitHub GraphQL response for ${owner}/${repo} releases`
        : `Failed to parse ${owner}/${repo} release ${operation.tag} response (GraphQL)`,
      { cause },
    )
  }
  if (parsed.errors?.length) {
    throw new Error(
      operation.tag === undefined
        ? `GraphQL repository.releases(${owner}/${repo}) returned errors: ${parsed.errors.map(error => error.message).join('; ')}`
        : `GraphQL repository.release(${owner}/${repo}, ${operation.tag}) returned errors: ${parsed.errors.map(error => error.message).join('; ')}`,
    )
  }
  return parsed.data?.repository
}

async function releasesViaGraphQl(
  owner: string,
  repo: string,
  runtime: GithubReleaseRuntime,
): Promise<ReleaseRow[]> {
  const repository = (await graphQl(
    owner,
    repo,
    releaseListQuery,
    {},
    runtime,
  )) as { releases?: { nodes?: Array<Record<string, unknown>> } } | undefined
  return (repository?.releases?.nodes ?? []).map(release => ({
    tag_name: String(release['tagName'] ?? ''),
    published_at: String(release['publishedAt'] ?? ''),
    assets:
      (
        release['releaseAssets'] as
          | { nodes?: Array<{ name: string }> }
          | undefined
      )?.nodes ?? [],
  }))
}

async function releasesViaRest(
  owner: string,
  repo: string,
  runtime: GithubReleaseRuntime,
): Promise<ReleaseRow[]> {
  const requestRuntime = { ...defaultRuntime, ...runtime }
  const response = await requestRuntime.request(
    `${githubApi}/repos/${owner}/${repo}/releases?per_page=100`,
  )
  recordReleaseChecksumGithubRateLimit(response.headers)
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${owner}/${repo} releases: ${response.status}`,
    )
  }
  if (response.body.length === 0) {
    return []
  }
  let parsed: unknown
  try {
    parsed = responseBody(response)
  } catch (cause) {
    throw new Error(`Failed to parse ${owner}/${repo} releases response`, {
      cause,
    })
  }
  return Array.isArray(parsed) ? (parsed as ReleaseRow[]) : []
}

export async function getLatestRelease(
  toolPrefix: string,
  repository: GithubReleaseRepository,
  options: { assetPattern?: string; nothrow?: boolean } = {},
  runtime: GithubReleaseRuntime = {},
): Promise<string | undefined> {
  const { owner, repo } = repository
  const { assetPattern, nothrow = false } = options
  return await retry(async () => {
    let releases = await releasesViaRest(owner, repo, runtime)
    if (releases.length === 0) {
      let fallback: ReleaseRow[]
      try {
        fallback = await releasesViaGraphQl(owner, repo, runtime)
      } catch (cause) {
        if (nothrow) {
          return undefined
        }
        throw new Error(
          `Failed to list ${owner}/${repo} releases: both REST and GraphQL backends degraded`,
          { cause },
        )
      }
      if (fallback.length > 0) {
        releases = fallback
      }
    }
    const matching = releases.filter(release => {
      if (!release.tag_name.startsWith(toolPrefix)) {
        return false
      }
      if (!release.assets?.length) {
        return false
      }
      return (
        !assetPattern ||
        release.assets.some(asset =>
          assetPattern.includes('*')
            ? new RegExp(
                `^${assetPattern
                  .split('*')
                  .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
                  .join('.*')}$`,
              ).test(asset.name)
            : asset.name === assetPattern,
        )
      )
    })
    matching.sort(
      (left, right) =>
        Date.parse(right.published_at) - Date.parse(left.published_at),
    )
    return matching[0]?.tag_name
  }, runtime)
}

export async function getReleaseAssetUrl(
  tag: string,
  assetName: string,
  repository: GithubReleaseRepository,
  options: { nothrow?: boolean } = {},
  runtime: GithubReleaseRuntime = {},
): Promise<string | undefined> {
  const { owner, repo } = repository
  const { nothrow = false } = options
  const assets = await retry(async () => {
    const requestRuntime = { ...defaultRuntime, ...runtime }
    const response = await requestRuntime.request(
      `${githubApi}/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    )
    recordReleaseChecksumGithubRateLimit(response.headers)
    if (!response.ok) {
      throw new Error(
        `Failed to fetch ${owner}/${repo} release ${tag}: ${response.status}`,
      )
    }
    if (response.body.length === 0) {
      let repositoryData:
        | { release?: Record<string, unknown> | null }
        | undefined
      try {
        repositoryData = (await graphQl(
          owner,
          repo,
          releaseAssetsQuery,
          { tag },
          runtime,
          { tag },
        )) as typeof repositoryData
      } catch (cause) {
        if (nothrow) {
          return undefined
        }
        throw new Error(
          `Failed to fetch ${owner}/${repo} release ${tag}: both REST and GraphQL backends degraded`,
          { cause },
        )
      }
      const release = repositoryData?.release
      if (!release) {
        if (nothrow) {
          return undefined
        }
        throw new Error(`Release ${tag} not found in ${owner}/${repo}`)
      }
      const releaseAssets = release['releaseAssets'] as
        | { nodes?: Array<{ name: string; downloadUrl: string }> }
        | undefined
      return (releaseAssets?.nodes ?? []).map(
        (asset: { name: string; downloadUrl: string }) => ({
          browser_download_url: asset.downloadUrl,
          name: asset.name,
        }),
      ) as ReleaseAsset[]
    }
    let release: { assets?: ReleaseAsset[] }
    try {
      release = responseBody(response) as typeof release
    } catch (cause) {
      throw new Error(
        `Failed to parse ${owner}/${repo} release ${tag} response`,
        { cause },
      )
    }
    if (!Array.isArray(release.assets)) {
      throw new Error(`Release ${tag} has no assets in ${owner}/${repo}`)
    }
    return release.assets
  }, runtime)
  if (!assets) {
    if (nothrow) {
      return undefined
    }
    throw new Error(`Release ${tag} not found in ${owner}/${repo}`)
  }
  const asset = assets.find(item => item.name === assetName)
  if (!asset) {
    if (nothrow) {
      return undefined
    }
    throw new Error(`Asset ${assetName} not found in release ${tag}`)
  }
  return asset.browser_download_url
}

export async function downloadReleaseAsset(
  tag: string,
  assetName: string,
  outputPath: string,
  repository: GithubReleaseRepository,
): Promise<void> {
  const url = await getReleaseAssetUrl(tag, assetName, repository)
  if (!url) {
    throw new Error(`Asset ${assetName} not found in release ${tag}`)
  }
  await downloadReleaseChecksumAsset(url, outputPath, {
    retries: 2,
    retryDelay: 5000,
  })
}
