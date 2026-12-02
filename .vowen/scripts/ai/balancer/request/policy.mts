import type { ServerResponse } from 'node:http'

import { balancerError } from '../errors.mts'
import {
  BLOCKED_PROVIDER_MESSAGE,
  isBlockedProviderReference,
} from '../provider-policy.mts'

export function refuseBlockedProviderRequest(
  response: ServerResponse,
  ...references: unknown[]
): boolean {
  if (!references.some(isBlockedProviderReference)) {
    return false
  }
  response.writeHead(403, { 'content-type': 'application/json' })
  response.end(
    JSON.stringify(balancerError('permission_error', BLOCKED_PROVIDER_MESSAGE)),
  )
  return true
}

export function providerModelFromBody(
  body: Buffer,
  original?: { readonly body: Buffer; readonly model: unknown } | undefined,
): unknown {
  if (original?.body === body) {
    return original.model
  }
  try {
    const value: unknown = JSON.parse(body.toString('utf8'))
    return value !== null && typeof value === 'object' && 'model' in value
      ? value.model
      : undefined
  } catch {
    return undefined
  }
}
