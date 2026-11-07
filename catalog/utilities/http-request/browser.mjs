// MIT licensed. See LICENSE in the generated library.

/// <reference lib="dom" />

import { fetchResponse } from './fetch/browser.mjs'

import { Uint8ArrayCtor } from '../primordials/array.mjs'

import { DateNow } from '../primordials/date.mjs'

import { ErrorCtor } from '../primordials/error.mjs'

import { HeadersPrototypeForEach } from '../primordials/headers.mjs'

import { JSONParse } from '../primordials/json.mjs'

import { MathMin, MathPow } from '../primordials/math.mjs'

import { PromiseCtor } from '../primordials/promise.mjs'

import { StringPrototypeToLowerCase } from '../primordials/string.mjs'

/**
 * @file Browser-safe HTTP request layer — mirrors the public surface of
 *   `@vowen/utilities/http-request` (`httpJson`, `httpText`, `httpRequest`,
 *   `HttpResponseError`) but uses the browser's `fetch` API instead of Node's
 *   `node:https`. Designed for Chrome MV3 service workers, content scripts,
 *   popups, and any other browser context that doesn't have `node:http` /
 *   `node:https` / `node:stream`. Consumers import from
 *   `@vowen/utilities/http-request/browser` directly, OR from
 *   `@vowen/utilities/http-request` inside a bundler that resolves the
 *   `browser` package.json conditional, as rolldown, vite, and esbuild do —
 *   the bundler picks this entry automatically. API parity with the Node side
 *   is the goal: same function names, same option shapes where browsers can
 *   support them, same error shape. Caveats:
 *
 *   - `HttpResponse.body` is `Uint8Array` here, vs Node's `Buffer`. Most callers
 *     use `arrayBuffer()` / `text()` / `json()` and don't care.
 *   - `HttpResponse.headers` is `Record<string, string>` here, vs Node's
 *     `IncomingHttpHeaders` (which has array-valued headers like `set-cookie`).
 *     Browser `fetch()` flattens repeated headers per spec.
 *   - Hooks (`onRequest` / `onResponse`) are not yet supported in the browser
 *     path. Add when needed.
 */

/**
 * Browser-side HTTP error. Mirrors the Node-side `HttpResponseError` shape
 * (same `.name`, same `.response.status/statusText` access pattern, same
 * `instanceof` semantics) but constructs from a `BrowserHttpResponse` instead
 * of a Node `HttpResponse`.
 */
export class HttpResponseError extends Error {
  response

  constructor(response, message) {
    const statusCode = response.status ?? 'unknown'
    const statusMessage = response.statusText || 'No status message'
    super(message ?? `HTTP ${statusCode}: ${statusMessage}`)
    this.name = 'HttpResponseError'
    this.response = response
  }
}

/**
 * Combine an external `signal` with an internal `timeout`-driven
 * AbortController so either can cancel the in-flight fetch.
 */
export function combineSignals(external, timeoutMs) {
  if (!timeoutMs) {
    return { signal: external, cleanup: () => {} }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let externalListener
  if (external) {
    if (external.aborted) {
      controller.abort()
    } else {
      externalListener = () => controller.abort()
      external.addEventListener('abort', externalListener)
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (external && externalListener) {
        external.removeEventListener('abort', externalListener)
      }
    },
  }
}

// `attempt` is called by the `combineSignals`-using paths below; declared
// near its callers.
// Rationale: near its callers
export async function attempt(url, options) {
  options = { __proto__: null, ...options }
  const method = options.method ?? 'GET'
  const init = buildBrowserRequestInit(method, options)
  const { signal, cleanup } = combineSignals(options.signal, options.timeout)
  if (signal) {
    init.signal = signal
  }
  const startedAt = DateNow()
  if (options.hooks?.onRequest) {
    options.hooks.onRequest({
      method,
      url,
      headers: options.headers,
      timeout: options.timeout,
    })
  }
  try {
    const response = await fetchResponse(url, init)
    const buffer = await response.arrayBuffer()
    if (
      options.maxResponseSize !== undefined &&
      buffer.byteLength > options.maxResponseSize
    ) {
      throw new ErrorCtor(
        `Response body (${buffer.byteLength} bytes) exceeds maxResponseSize (${options.maxResponseSize})`,
      )
    }
    const body = new Uint8ArrayCtor(buffer)
    const headers = headersToRecord(response.headers)
    if (options.hooks?.onResponse) {
      options.hooks.onResponse({
        method,
        url,
        duration: DateNow() - startedAt,
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    return {
      body,
      headers,
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      url: response.url,
      arrayBuffer() {
        return buffer
      },
      text() {
        return decodeText(body)
      },
      json() {
        return JSONParse(decodeText(body))
      },
    }
  } catch (err) {
    if (options.hooks?.onResponse) {
      options.hooks.onResponse({
        method,
        url,
        duration: DateNow() - startedAt,
        error: err instanceof Error ? err : new ErrorCtor(String(err)),
      })
    }
    throw err
  } finally {
    cleanup()
  }

  function buildBrowserRequestInit(requestMethod, requestOptions) {
    const opts = { __proto__: null, ...requestOptions }
    const requestInit = { method: requestMethod }
    if (opts.headers) {
      requestInit.headers = opts.headers
    }
    if (opts.body !== undefined) {
      requestInit.body = opts.body
    }
    if (opts.followRedirects === false) {
      requestInit.redirect = 'manual'
    }
    return requestInit
  }
}

export function decodeText(bytes) {
  return new TextDecoder('utf-8').decode(bytes)
}

/**
 * Per-attempt request info passed to `hooks.onRequest`. Mirrors the Node-side
 * `HttpHookRequestInfo` shape so callers can share hook implementations.
 */

/**
 * Per-attempt response info passed to `hooks.onResponse`. Populates `status`
 * on success and `error` on network failure.
 */

/**
 * Browser-shaped HTTP response. Surface mirrors the Node-side `HttpResponse`
 * but with browser-native body types.
 */

export function headersToRecord(headers) {
  const out = {}
  HeadersPrototypeForEach(headers, (value, key) => {
    out[StringPrototypeToLowerCase(key)] = value
  })
  return out
}

/**
 * GET / POST a binary endpoint, returning the response bytes undecoded.
 *
 * Sets `Accept: application/octet-stream`; user-supplied headers win. Use this
 * instead of `httpText` for any `application/octet-stream` reply — a tarball
 * run through UTF-8 text decoding is corrupted silently, because every byte
 * sequence that is not valid UTF-8 is replaced rather than rejected. Throws
 * `HttpResponseError` on non-2xx.
 */
export async function httpBytes(url, options) {
  const opts = { __proto__: null, ...options }
  const headers = {
    Accept: 'application/octet-stream',
    ...opts.headers,
  }
  const response = await httpRequest(url, {
    ...opts,
    headers,
    throwOnError: true,
  })
  return response.body
}

/**
 * GET / POST a JSON endpoint. Automatically sets `Accept: application/json`,
 * plus `Content-Type: application/json` when a body is present. Throws
 * `HttpResponseError` on non-2xx.
 */
export async function httpJson(url, options) {
  const opts = { __proto__: null, ...options }
  const headers = {
    Accept: 'application/json',
    ...opts.headers,
  }
  if (opts.body !== undefined && !('Content-Type' in headers)) {
    headers['Content-Type'] = 'application/json'
  }
  const response = await httpRequest(url, {
    ...opts,
    headers,
    throwOnError: true,
  })
  return response.json()
}

/**
 * Lower-level HTTP request. Use `httpJson` / `httpText` for the common cases.
 * Returns the response unconditionally — callers inspect `.ok` or pass
 * `throwOnError: true` to get a thrown `HttpResponseError` on non-2xx.
 */
export async function httpRequest(url, options) {
  const opts = { __proto__: null, ...options }
  const maxAttempts = (opts.retries ?? 0) + 1
  const baseDelay = opts.retryDelay ?? 250
  // Cap each backoff wait so a high `retries` count can't stall for minutes.
  const maxDelay = opts.retryDelayMax ?? 30_000
  let lastError
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const response = await attempt(url, opts)
      // 5xx → eligible for retry
      if (response.status >= 500 && i + 1 < maxAttempts) {
        await sleep(MathMin(baseDelay * MathPow(2, i), maxDelay))
        continue
      }
      if (opts.throwOnError && !response.ok) {
        throw new HttpResponseError(response)
      }
      return response
    } catch (err) {
      lastError = err
      if (opts.signal?.aborted) {
        throw err
      }
      // Network errors are eligible for retry; HttpResponseError thrown
      // by throwOnError is not, because it is an explicit failure signal.
      if (err instanceof HttpResponseError) {
        throw err
      }
      if (i + 1 < maxAttempts) {
        await sleep(MathMin(baseDelay * MathPow(2, i), maxDelay))
        continue
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new ErrorCtor(`HTTP request to ${url} failed`)
}

/**
 * GET / POST a text endpoint. Throws `HttpResponseError` on non-2xx.
 */
export async function httpText(url, options) {
  const response = await httpRequest(url, {
    ...options,
    throwOnError: true,
  })
  return response.text()
}

export function sleep(ms) {
  return new PromiseCtor(resolve => setTimeout(resolve, ms))
}
