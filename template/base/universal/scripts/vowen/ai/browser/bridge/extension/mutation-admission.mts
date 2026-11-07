import {
  finalizeMutationReceipt,
  reserveMutationReceipt,
} from './mutation-receipts.mts'
import { response } from './state.mts'
import type { BrowserBridgeRequest } from './types.mts'
import type { BrowserBridgeResponse } from '../protocol.mts'

export async function runBrowserMutationReceipt(
  request: BrowserBridgeRequest,
  operation: () => Promise<BrowserBridgeResponse>,
): Promise<BrowserBridgeResponse> {
  const refused = await reserveMutationReceipt(request)
  if (refused) {
    return refused
  }
  let result: BrowserBridgeResponse
  try {
    result = await operation()
    if (
      result.error?.code === 'TAB_GROUP_CLEANUP_PENDING' ||
      result.error?.code === 'CLEANUP_PENDING'
    ) {
      result = { ...result, effect: 'unknown' }
    }
  } catch {
    result = response(request, {
      code: 'MUTATION_OPERATION_FAILED',
      effect: 'unknown',
    })
  }
  try {
    await finalizeMutationReceipt(request, result)
    return result
  } catch {
    return response(request, {
      code: 'MUTATION_RECEIPT_PERSISTENCE_FAILED',
      effect: 'unknown',
    })
  }
}
