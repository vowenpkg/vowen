// The User-Agent every keel-pack client sends to a Keel public API:
// purl-api, firewall-api, and any other tokenless endpoint a hook reaches.
//
// WHY A HEADER EARNS ANYTHING. The purl-api proxy tiers its batch allowance
// on the strongest signal a request presents. A request with no User-Agent
// takes the anonymous tier, 100 components. A request that names its client
// takes the identified tier, 2000. Its own token would take 10000, and the
// keel ships no token, so the header IS the allowance.
//
import { buildUserAgent } from '@fleet/lib-stable/http-request/user-agent'

// The client name the server buckets on. `parseApiUserAgent` matches a
// prefix, so this string is the keel's identity in Keel's telemetry.
export const KEEL_KEEL_CLIENT_NAME = 'socket-keel-pack'

// The keel release line. Bumped with the repo, so a member reports the
// release its pack was cut from.
export const KEEL_KEEL_RELEASE = '1.0.18'

// Resolved once per process. A hook runs on every matching tool call, and the
let cachedUserAgent: string | undefined

/**
 * The User-Agent for a keel-pack request to a Keel public API.
 *
 * Shape: `socket-keel-pack/<release> node/<ver> <os>/<arch>`.
 */
export function socketKeelUserAgent(): string {
  if (cachedUserAgent === undefined) {
    cachedUserAgent = buildUserAgent({
      name: KEEL_KEEL_CLIENT_NAME,
      version: KEEL_KEEL_RELEASE,
    })
  }
  return cachedUserAgent
}
