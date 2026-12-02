/**
 * @file The address a generated vowen report is reachable at. Its own module
 *   because two callers need it and neither should own it: `serve/reports.mts`
 *   binds the port and registers the route, and the statusline wraps a
 *   hyperlink around the meter pointing at the page. One definition means the
 *   link can never aim somewhere nothing is listening. WHY NOT `file://`. A
 *   file URL carries the author's home directory, so it is useless the moment
 *   it is pasted anywhere another machine reads it, and it puts every report in
 *   one opaque origin, so a page's `fetch` of the data it wrote beside itself
 *   is a cross-origin read from `null` and is blocked. The portless host fixes
 *   both: one stable name, one real origin per report directory.
 */

import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { normalizePath } from '../paths/normalize.mts'

import { vowenReportsRoot } from '../spend/report/path.mts'

/**
 * The portless route name. One name for every vowen report, so a URL a reader
 * has seen once keeps working when a new generator is added.
 */
export const REPORTS_ROUTE = 'vowen-reports'

/**
 * The port the local server binds. Fixed rather than ephemeral: portless maps a
 * name to a port, so a moving port means re-registering the route every run.
 */
export const REPORTS_PORT = 4310

/**
 * The port an http URL carries implicitly, so a URL naming it is noise.
 */
export const HTTP_DEFAULT_PORT = 80

/**
 * The port an https URL carries implicitly, so a URL naming it is noise.
 */
export const HTTPS_DEFAULT_PORT = 443

/**
 * Where portless records whether its proxy is serving TLS.
 */
export const PORTLESS_PROXY_TLS_PATH = path.join(
  os.homedir(),
  '.portless',
  'proxy.tls',
)

/**
 * Where portless records the port its proxy bound.
 *
 * Read from the user's home directory rather than the repo, because one proxy
 * serves every checkout on the machine.
 */
export const PORTLESS_PROXY_PORT_PATH = path.join(
  os.homedir(),
  '.portless',
  'proxy.port',
)

/**
 * The port the portless proxy is listening on.
 *
 * Binding 443 needs root, so on a machine where the proxy was started without
 * it, portless falls back to an unprivileged port and a URL that omits the port
 * reaches nothing. Reading the recorded port is what keeps the link honest.
 * Falling back to 443 covers the proxy having never run, which is also the case
 * where the route does not resolve at all, so the emitted URL being wrong in
 * that one case costs nothing.
 */
export function portlessProxyPort(): number {
  let recorded
  try {
    recorded = readFileSync(PORTLESS_PROXY_PORT_PATH, 'utf8')
  } catch {
    return HTTPS_DEFAULT_PORT
  }
  const port = Number.parseInt(recorded.trim(), 10)
  return Number.isInteger(port) && port > 0 && port <= 65_535
    ? port
    : HTTPS_DEFAULT_PORT
}

/**
 * Whether the portless proxy is serving TLS.
 *
 * Portless records a `proxy.tls` marker file when HTTPS is enabled and omits it
 * when serving plain HTTP. Binding 443 also implies HTTPS.
 */
export function portlessProxyTls(): boolean {
  return (
    existsSync(PORTLESS_PROXY_TLS_PATH) ||
    portlessProxyPort() === HTTPS_DEFAULT_PORT
  )
}

/**
 * The stable URL a report is reachable at.
 */
export function reportsUrl(relativePath = ''): string {
  const suffix = relativePath.replace(/^\/+/, '')
  const port = portlessProxyPort()
  const tls = portlessProxyTls()
  const protocol = tls ? 'https' : 'http'
  const defaultPort = tls ? HTTPS_DEFAULT_PORT : HTTP_DEFAULT_PORT
  const authority =
    port === defaultPort
      ? `${REPORTS_ROUTE}.localhost`
      : `${REPORTS_ROUTE}.localhost:${port}`
  return `${protocol}://${authority}/${suffix}`
}

/**
 * The href for a report file on disk.
 *
 * A path inside the reports directory becomes a portless URL; anything else
 * falls back to `file://`. The fallback is what keeps a caller honest about
 * reports written somewhere else rather than silently pointing at a route that
 * does not serve them.
 */
export function reportHref(
  target: string,
  reportsDir: string = vowenReportsRoot(),
): string {
  const root = normalizePath(path.resolve(reportsDir))
  const resolved = normalizePath(path.resolve(target))
  if (resolved !== root && !resolved.startsWith(`${root}/`)) {
    return pathToFileURL(target).href
  }
  return reportsUrl(resolved.slice(root.length))
}
