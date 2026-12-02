// MIT licensed. See LICENSE in the generated library.

/**
 * @file Types for HTTP request configuration — options, hooks, and Node
 *   `IncomingMessage` aliases. Split out of `http-request/types.ts` for size
 *   hygiene.
 *
 *   - `IncomingResponse` / `IncomingRequest` — Node IncomingMessage aliases
 *   - `HttpHookRequestInfo` / `HttpHookResponseInfo` / `HttpHooks` —
 *     observability
 *   - `HttpRequestOptions` — the main request configuration interface
 */

/**
 * IncomingMessage received as a response to a client request (http.request
 * callback).
 */

/**
 * IncomingMessage received as a request in a server handler (http.createServer
 * callback).
 */

/**
 * Information passed to the onRequest hook before each request attempt.
 */

/**
 * Information passed to the onResponse hook after each request attempt.
 */

/**
 * Lifecycle hooks for observing HTTP request/response events. Hooks fire
 * per-attempt, so retries produce multiple hook calls.
 */

/**
 * Configuration options for HTTP/HTTPS requests.
 */
