// MIT licensed. See LICENSE in the generated library.

/**
 * @file Types for HTTP response surface — `HttpResponse` with its fetch-like
 *   body accessors, and `HttpResponseError` for `throwOnError`. Split out of
 *   `http-request/types.ts` for size hygiene.
 */

/**
 * HTTP response object with fetch-like interface. Provides multiple ways to
 * access the response body.
 */

/**
 * Error thrown when an HTTP response has a non-2xx status code and
 * `throwOnError` is enabled. Carries the full `HttpResponse` so callers can
 * inspect status, headers, and body.
 */
export class HttpResponseError extends Error {
  response

  constructor(response, message) {
    const statusCode = response.status ?? 'unknown'
    const statusMessage = response.statusText || 'No status message'
    super(message ?? `HTTP ${statusCode}: ${statusMessage}`)
    this.name = 'HttpResponseError'
    this.response = response
    Error.captureStackTrace(this, HttpResponseError)
  }
}
