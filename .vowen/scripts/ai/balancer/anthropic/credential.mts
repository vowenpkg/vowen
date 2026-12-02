import { resolveAnthropicApiKey } from '../../anthropic-key.mts'

import type { OutgoingHttpHeaders } from 'node:http'

export const BALANCER_AUTH_SENTINEL = 'ai-balancer'

export async function attachAnthropicCredential(
  headers: OutgoingHttpHeaders,
): Promise<boolean> {
  const sentinelKey = headers['x-api-key'] === BALANCER_AUTH_SENTINEL
  const sentinelBearer =
    headers['authorization'] === `Bearer ${BALANCER_AUTH_SENTINEL}`
  if (!sentinelKey && !sentinelBearer) {
    return true
  }
  if (sentinelKey) {
    delete headers['x-api-key']
  }
  if (sentinelBearer) {
    delete headers['authorization']
  }
  if (headers['x-api-key'] || headers['authorization']) {
    return true
  }
  const resolved = await resolveAnthropicApiKey()
  if (!resolved) {
    return false
  }
  headers['x-api-key'] = resolved.key
  return true
}
