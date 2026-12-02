/**
 * @file The facts a request is routed on, lifted out of the `proxy.mts` request
 *   handler: the parsed body and model name, then the provider that serves the
 *   first hop. Reading the body also records the file paths it names, because
 *   a path that resolves to a private repo blocks training models for the rest
 *   of the session, and the request carrying that path is the one whose model
 *   must be gated on it.
 */

import { getScriptLogger } from '../../../process/script-output.mts'

import { carriesImageInput } from '../image/inputs.mts'
import { anthropicModelFamily, mapToPrimaryModel } from '../routing.mts'
import { primaryRungVerdict } from '../rung-policy.mts'
import { PRIMARY_PROVIDER } from '../transport.mts'
import {
  extractFilePathsFromRequest,
  recordFileAccesses,
} from '../../model/training-policy.mts'
import { PROVIDER_ANTHROPIC } from '../../../spend/offload.mts'

import type { BalancerUpstream } from '../transport.mts'

const scriptLogger = getScriptLogger()
const logger = { info: scriptLogger.log }

export type BalancerRequestBody = {
  readonly model: string | undefined
  readonly parsed: Record<string, unknown> | undefined
}

/**
 * Parse the request body and record the file paths it names. A body that is not
 * JSON parses to `undefined` and forwards as-is — the balancer never blocks on
 * an unexpected shape.
 */
export async function readBalancerRequestBody(
  body: Buffer,
): Promise<BalancerRequestBody> {
  let parsed: Record<string, unknown> | undefined
  try {
    const value: unknown = JSON.parse(body.toString('utf8'))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { model: undefined, parsed: undefined }
    }
    parsed = value as Record<string, unknown>
  } catch {
    // Not JSON — forward as-is to the primary provider's endpoint.
    return { model: undefined, parsed: undefined }
  }
  const filePaths = extractFilePathsFromRequest(parsed)
  if (filePaths.length > 0) {
    await recordFileAccesses(filePaths)
  }
  const model = parsed['model']
  return { model: typeof model === 'string' ? model : undefined, parsed }
}

export type BalancerRequestPrimary = {
  readonly carriesImage: boolean
  readonly family: string | undefined
  readonly isAnthropicRequest: boolean
  readonly primary: BalancerUpstream
}

/**
 * Resolve the provider serving the first hop, and the two body facts the route
 * turns on. The primary is the FIRST hop and the rung policy sees it here: a
 * general request pinned to a free seat drops to the Anthropic floor, where the
 * client's own paid credential already is.
 */
export function resolveBalancerRequestPrimary(
  config: BalancerRequestBody,
): BalancerRequestPrimary {
  const { model, parsed } = config
  const family = model === undefined ? undefined : anthropicModelFamily(model)
  const pinnedPrimary = PRIMARY_PROVIDER
  const verdict = primaryRungVerdict(
    pinnedPrimary,
    (model === undefined
      ? undefined
      : mapToPrimaryModel(model, pinnedPrimary)) ?? pinnedPrimary,
  )
  if (!verdict.admitted) {
    logger.info(`ai-balancer: primary refused, ${verdict.reason}`)
  }
  return {
    carriesImage: parsed !== undefined && carriesImageInput(parsed),
    family,
    isAnthropicRequest: family !== undefined,
    primary: verdict.admitted ? pinnedPrimary : PROVIDER_ANTHROPIC,
  }
}
