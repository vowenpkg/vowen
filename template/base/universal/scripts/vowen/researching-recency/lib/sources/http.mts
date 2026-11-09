import { safeProcessEnv } from '../../../process/safe-env.mts'
import { errorMessage } from '../../../errors/message.mts'

export { errorMessage }

const MAX_REDIRECTS = 5

export interface HttpOptions {
  body?: string | undefined
  headers?: Record<string, string> | undefined
  method?: string | undefined
  timeout?: number | undefined
}

export interface HttpResult {
  body: Uint8Array
  headers: Headers
  ok: boolean
  status: number
  statusText: string
}

function assertHttpUrl(value: string): URL {
  const url = new URL(value)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme: ${url.protocol}`)
  }
  return url
}

function userAgent(): string {
  const env = safeProcessEnv()
  const base =
    `socketsecurity-lib/${env?.['INLINED_LIB_VERSION'] ?? '0.0.0'} ` +
    `node/${process.version} ${process.platform}/${process.arch}`
  const caller = env?.['SOCKET_CALLER_USER_AGENT']
  if (!caller) {
    return base
  }
  const clean = caller
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 256)
  return clean ? `${base} ${clean}` : base
}

function enrichRequestError(
  error: unknown,
  url: URL,
  method: string,
  timeout: number,
  signal: AbortSignal,
): Error {
  if (signal.aborted) {
    return new Error(
      `${method} request timed out after ${timeout}ms: ${url}\n→ Server did not respond in time.\n→ Try: Increase timeout or check network connectivity.`,
      { cause: error },
    )
  }
  const cause =
    error instanceof Error && error.cause instanceof Error ? error.cause : error
  const code =
    typeof cause === 'object' && cause !== null && 'code' in cause
      ? String(cause.code)
      : undefined
  const guidance: Record<string, string> = {
    ECONNREFUSED:
      'Connection refused. Server is unreachable.\n→ Check: Network connectivity and firewall settings.',
    ENOTFOUND:
      'DNS lookup failed. Cannot resolve hostname.\n→ Check: Internet connection and DNS settings.',
    ETIMEDOUT:
      'Connection timed out. Network or server issue.\n→ Try: Check network connectivity and retry.',
    ECONNRESET:
      'Connection reset by server. Possible network interruption.\n→ Try: Retry the request.',
    EPIPE:
      'Broken pipe. Server closed connection unexpectedly.\n→ Check: Authentication credentials and permissions.',
    CERT_HAS_EXPIRED:
      'SSL/TLS certificate error.\n→ Check: System time and date are correct.\n→ Try: Update CA certificates on your system.',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE:
      'SSL/TLS certificate error.\n→ Check: System time and date are correct.\n→ Try: Update CA certificates on your system.',
  }
  const detail = code ? (guidance[code] ?? `Error code: ${code}`) : undefined
  return new Error(
    `${method} request failed: ${url}${detail ? `\n→ ${detail}` : ''}`,
    { cause: error },
  )
}

async function redirected(
  response: Response,
  url: URL,
  headers: Record<string, string>,
  redirects: number,
): Promise<{ url: URL; headers: Record<string, string> } | undefined> {
  if (
    response.status < 300 ||
    response.status >= 400 ||
    !response.headers.has('location')
  ) {
    return undefined
  }
  if (redirects >= MAX_REDIRECTS) {
    throw new Error(`Too many redirects (exceeded maximum: ${MAX_REDIRECTS})`)
  }
  await response.body?.cancel()
  const location = response.headers.get('location')!
  const nextUrl = new URL(location, url)
  if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
    throw new Error(`Redirect Location has an unsupported scheme: ${location}`)
  }
  const next = assertHttpUrl(nextUrl.toString())
  if (url.protocol === 'https:' && next.protocol !== 'https:') {
    throw new Error(`Redirect from HTTPS to HTTP is not allowed: ${next}`)
  }
  if (url.origin !== next.origin) {
    headers = { ...headers }
    for (const key of Object.keys(headers)) {
      if (
        [
          'authorization',
          'cookie',
          'proxy-authenticate',
          'proxy-authorization',
        ].includes(key.toLowerCase())
      ) {
        delete headers[key]
      }
    }
  }
  return { url: next, headers }
}

async function request(
  input: string,
  options: HttpOptions = {},
): Promise<HttpResult> {
  let url = assertHttpUrl(input)
  let headers = {
    'Accept-Encoding': 'gzip, br',
    'User-Agent': userAgent(),
    ...options.headers,
  }
  const timeout = options.timeout ?? 30_000
  const method = options.method ?? 'GET'

  for (let redirects = 0; ; redirects += 1) {
    const signal = AbortSignal.timeout(timeout)
    let response: Response
    try {
      response = await fetch(url, {
        body: options.body,
        headers,
        method,
        redirect: 'manual',
        signal,
      })
    } catch (error) {
      throw enrichRequestError(error, url, method, timeout, signal)
    }
    const redirect = await redirected(response, url, headers, redirects)
    if (!redirect) {
      return {
        body: new Uint8Array(await response.arrayBuffer()),
        headers: response.headers,
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
      }
    }
    url = redirect.url
    headers = redirect.headers
  }
}

export async function httpResponse(
  url: string,
  options?: HttpOptions,
): Promise<HttpResult> {
  return await request(url, options)
}

function responseText(response: HttpResult): string {
  return new TextDecoder().decode(response.body)
}

function responseJson<T>(response: HttpResult): T {
  try {
    return JSON.parse(responseText(response)) as T
  } catch (error) {
    throw new Error('Failed to parse JSON response', { cause: error })
  }
}

function throwOnError(response: HttpResult): void {
  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status}: ${response.statusText || 'No status message'}`,
    )
  }
}

export async function httpJson<T = unknown>(
  url: string,
  options?: HttpOptions,
): Promise<T> {
  const body = options?.body
  const response = await request(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : undefined),
      ...options?.headers,
    },
  })
  throwOnError(response)
  return responseJson<T>(response)
}

export async function httpText(
  url: string,
  options?: HttpOptions,
): Promise<string> {
  const body = options?.body
  const response = await request(url, {
    ...options,
    headers: {
      Accept: 'text/plain',
      ...(body ? { 'Content-Type': 'text/plain' } : undefined),
      ...options?.headers,
    },
  })
  throwOnError(response)
  return responseText(response)
}
