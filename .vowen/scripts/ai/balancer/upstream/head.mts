import { PROVIDER_COPILOT } from '../copilot/rungs.mts'
import { copilotRequestHead } from '../copilot/request.mts'
import { attachAnthropicCredential } from '../anthropic/credential.mts'
import {
  OPENAI_CHAT_PATHS,
  PROVIDER_MESSAGES_PATHS,
  upstreamHostHeader,
} from '../transport.mts'
import { attachProviderCredential } from '../routing.mts'

import type { OutgoingHttpHeaders } from 'node:http'

import type { BalancerRouteKind } from '../request/route.mts'
import type { BalancerUpstream, UpstreamAddress } from '../transport.mts'

/**
 * The forwarded request's head, or the signal that the chosen rung has no
 * credential. A rung with no credential is a dead end, so it is reported rather
 * than sent: an uncredentialed request comes back `404 Model not found,
 * inaccessible`, which sends the operator to their model picker instead of to
 * the missing key.
 */
export type UpstreamHead =
  | { readonly kind: 'credential-missing'; readonly provider: BalancerUpstream }
  | {
      readonly headers: OutgoingHttpHeaders
      readonly kind: 'head'
      readonly path: string
      readonly upstream: UpstreamAddress
    }

export type UpstreamHeadConfig = {
  readonly clientHeaders: OutgoingHttpHeaders
  readonly requestBody?: unknown | undefined
  readonly copilotKind?: 'conversation' | 'compaction' | undefined
  /**
   * Set when the forwarded body differs in size from what the client sent.
   */
  readonly contentLength: number | undefined
  readonly primary: BalancerUpstream
  readonly requestPath: string
  readonly routeKind: BalancerRouteKind
  readonly upstream: UpstreamAddress
}

// The query string, `?beta=true` from Claude Code being the usual one, is
// stripped for the comparison but preserved on the forwarded request.
function primaryBoundPath(
  requestPath: string,
  routeKind: BalancerRouteKind,
  primary: BalancerUpstream,
): string {
  const urlPath = new URL(requestPath, 'http://localhost').pathname
  if (urlPath !== '/v1/messages') {
    return requestPath
  }
  const routed =
    routeKind === 'openai-offload'
      ? OPENAI_CHAT_PATHS[primary]
      : PROVIDER_MESSAGES_PATHS[primary]
  return routed ?? requestPath
}

/**
 * Build the forwarded request's headers and path for the chosen route. The
 * client's Host names the balancer, not the upstream, and a remote edge routes
 * on Host, so it is rewritten to the upstream's authority.
 */
export async function buildUpstreamHead(
  config: UpstreamHeadConfig,
): Promise<UpstreamHead> {
  const { primary, requestPath, routeKind } = config
  const headers: OutgoingHttpHeaders = { ...config.clientHeaders }
  if (config.contentLength !== undefined) {
    headers['content-length'] = String(config.contentLength)
  }
  headers['host'] = upstreamHostHeader(config.upstream)
  if (routeKind === 'passthrough') {
    if (!(await attachAnthropicCredential(headers))) {
      return { kind: 'credential-missing', provider: 'anthropic' }
    }
    return {
      headers,
      kind: 'head',
      path: requestPath,
      upstream: config.upstream,
    }
  }
  if (primary === PROVIDER_COPILOT) {
    const copilot = await copilotRequestHead(
      headers,
      config.requestBody,
      config.copilotKind,
    )
    return copilot
      ? { ...copilot, kind: 'head' }
      : { kind: 'credential-missing', provider: primary }
  }
  if (!(await attachProviderCredential(headers, primary))) {
    return { kind: 'credential-missing', provider: primary }
  }
  return {
    headers,
    kind: 'head',
    path: primaryBoundPath(requestPath, routeKind, primary),
    upstream: config.upstream,
  }
}
