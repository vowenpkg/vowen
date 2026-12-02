import { openAsBlob } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

const API_BASE_URL = 'https://api.socket.dev/v0/'
const PURL_API_BASE_URL = 'https://purl-api.socket.dev/'

export interface ApiResult<T = unknown> {
  readonly success: boolean
  readonly status?: number
  readonly data?: T
  readonly error?: string
}

export interface VowenApiClientOptions {
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}

/**
 * Parse PURL API JSON or newline-delimited JSON responses.
 */
export function parsePurlRecords(text: string): unknown[] {
  const trimmed = text.trim()
  if (trimmed === '') return []
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    // PURL batch responses may stream one record per line.
  }
  return trimmed
    .split(/\r?\n/u)
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

export class VowenApiClient {
  readonly #token: string
  readonly #fetch: typeof fetch
  readonly #timeoutMs: number

  constructor(token: string, options: VowenApiClientOptions = {}) {
    const credential = token.trim()
    if (credential === '') throw new TypeError('Socket API token is required.')
    if (credential.length > 1024 || /[\r\n]/u.test(credential)) {
      throw new TypeError('Socket API token is invalid.')
    }
    this.#token = credential
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#timeoutMs = options.timeoutMs ?? 45_000
  }

  async getQuota(): Promise<ApiResult> {
    return await this.#jsonRequest(new URL('quota', API_BASE_URL))
  }

  async listOrganizations(): Promise<
    ApiResult<{
      organizations: Record<string, { slug?: string }>
    }>
  > {
    return await this.#jsonRequest(new URL('organizations', API_BASE_URL))
  }

  async batchPackageFetch(
    payload: unknown,
    query: Record<string, string | boolean> = {},
  ): Promise<ApiResult<unknown[]>> {
    const url = new URL('batch', PURL_API_BASE_URL)
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, String(value))
    }
    try {
      const response = await this.#fetch(url, {
        method: 'POST',
        headers: {
          ...this.#headers(),
          accept: 'application/x-ndjson, application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.#timeoutMs),
        redirect: 'error',
      })
      const text = await response.text()
      if (!response.ok) {
        return {
          success: false,
          status: response.status,
          error: text.slice(0, 2_000),
        }
      }
      return {
        success: true,
        status: response.status,
        data: parsePurlRecords(text),
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async createOrgFullScanFromArchive(
    orgSlug: string,
    archivePath: string,
    query: Record<string, string | boolean> = {},
  ): Promise<ApiResult<{ id?: string }>> {
    const url = new URL(
      `orgs/${encodeURIComponent(orgSlug)}/full-scans/archive`,
      API_BASE_URL,
    )
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, String(value))
    }
    const archive = await openAsBlob(archivePath)
    const filename = path.basename(archivePath)
    const form = new FormData()
    form.append(filename || 'archive', archive, filename || 'archive')
    return await this.#jsonRequest(url, { method: 'POST', body: form })
  }

  async streamFullScan(
    orgSlug: string,
    scanId: string,
  ): Promise<ApiResult<{ rawResponse?: Readable }>> {
    const url = new URL(
      `orgs/${encodeURIComponent(orgSlug)}/full-scans/${encodeURIComponent(scanId)}`,
      API_BASE_URL,
    )
    try {
      const response = await this.#fetch(url, {
        headers: this.#headers(),
        signal: AbortSignal.timeout(this.#timeoutMs),
        redirect: 'error',
      })
      if (!response.ok) {
        return {
          success: false,
          status: response.status,
          error: await response.text(),
        }
      }
      return {
        success: true,
        status: response.status,
        data: {
          rawResponse: response.body
            ? Readable.fromWeb(response.body)
            : undefined,
        },
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async #jsonRequest<T = unknown>(
    url: URL,
    options: { method?: string; body?: BodyInit; bearer?: boolean } = {},
  ): Promise<ApiResult<T>> {
    try {
      const response = await this.#fetch(url, {
        method: options.method ?? 'GET',
        headers: {
          ...this.#headers(options.bearer),
          ...(options.body instanceof FormData
            ? {}
            : options.body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
          accept: 'application/json',
        },
        body: options.body,
        signal: AbortSignal.timeout(this.#timeoutMs),
        redirect: 'error',
      })
      const text = await response.text()
      if (!response.ok) {
        return {
          success: false,
          status: response.status,
          error: text.slice(0, 2_000),
        }
      }
      return {
        success: true,
        status: response.status,
        data: text === '' ? undefined : (JSON.parse(text) as T),
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  #headers(bearer = false): HeadersInit {
    const credential = bearer
      ? `Bearer ${this.#token}`
      : `Basic ${Buffer.from(`${this.#token}:`).toString('base64')}`
    return { authorization: credential }
  }
}
