import type { BrowserBridgeRequest } from './types.mts'
import type { BrowserBridgeResponse } from '../protocol.mts'

export function response(
  request: BrowserBridgeRequest,
  config: {
    code?: string | undefined
    effect?: string | undefined
    ok?: boolean | undefined
    result?: unknown | undefined
    sessionRevision?: number | undefined
  },
): BrowserBridgeResponse {
  const {
    code,
    effect = 'none',
    ok = false,
    result,
    sessionRevision,
  } = {
    __proto__: null,
    ...config,
  } as typeof config
  return {
    __proto__: null,
    effect,
    ok,
    requestId: request.requestId,
    ...(sessionRevision === undefined ? {} : { sessionRevision }),
    ...(ok ? { result } : { error: { code, message: code } }),
  } as unknown as BrowserBridgeResponse
}
