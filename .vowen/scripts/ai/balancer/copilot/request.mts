import type { CopilotRequestOptions } from '../../copilot/auth.mts'
import type { OutgoingHttpHeaders } from 'node:http'
import type { UpstreamAddress } from '../transport.mts'
import {
  copilotApiEndpoint,
  copilotRequestHeaders,
  resolveCopilotAuthorization,
} from '../../copilot/auth.mts'
import { isCompactionRequest } from '../context-budget.mts'
import type { BalancerUpstream } from '../transport.mts'
import { COPILOT_CHAT_PATH, PROVIDER_COPILOT } from './rungs.mts'

export async function copilotRequestHead(
  clientHeaders: OutgoingHttpHeaders,
  body?: unknown | undefined,
  kind?: CopilotRequestOptions['kind'] | undefined,
): Promise<
  | { headers: OutgoingHttpHeaders; upstream: UpstreamAddress; path: string }
  | undefined
> {
  const auth = await resolveCopilotAuthorization()
  if (!auth) {
    return undefined
  }
  let upstream: UpstreamAddress
  try {
    const url = new URL(copilotApiEndpoint(auth.baseURL))
    upstream = { host: url.hostname, port: 443 }
  } catch {
    return undefined
  }
  const headers = { ...clientHeaders }
  for (const name of [
    'authorization',
    'x-api-key',
    'x-fireworks-api-key',
    'cookie',
    'x-initiator',
    'copilot-vision-request',
    'x-interaction-type',
    'x-interaction-id',
    'openai-intent',
    'x-github-api-version',
  ]) {
    delete headers[name]
  }
  Object.assign(headers, auth.headers, copilotRequestHeaders(body, { kind }), {
    host: upstream.host,
  })
  return { headers, upstream, path: COPILOT_CHAT_PATH }
}

export function copilotBodyConfig(
  primary: BalancerUpstream,
  body: Buffer,
  original: Record<string, unknown> | undefined,
): {
  requestBody?: unknown | undefined
  copilotKind?: 'conversation' | 'compaction' | undefined
} {
  if (primary !== PROVIDER_COPILOT || !original) {
    return {}
  }
  return {
    requestBody: JSON.parse(body.toString('utf8')),
    copilotKind: isCompactionRequest(original) ? 'compaction' : 'conversation',
  }
}
