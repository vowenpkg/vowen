import { isBlockedProviderReference } from '../provider-policy.mts'
import { PROVIDER_COPILOT } from '../copilot/rungs.mts'
import { copilotRequestHead } from '../copilot/request.mts'
import type { UpstreamAddress } from '../transport.mts'
import { attachAnthropicCredential } from '../anthropic/credential.mts'
import {
  agentForUpstream,
  OPENAI_CHAT_PATHS,
  providerWireModelId,
  transformBodyIfImage,
  upstreamHostHeader,
} from '../transport.mts'
import { anthropicToOpenAI } from '../anthropic/to-openai.mts'
import { attachProviderCredential } from '../routing.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
} from '../../../spend/offload.mts'

import type { OutgoingHttpHeaders } from 'node:http'

import type { FailoverCandidate } from './index.mts'
import type { replaceImageInputs } from '../image/inputs.mts'

const DEFAULT_CHAT_PATH = '/v1/chat/completions'

export type FailoverAttempt = {
  readonly agent: ReturnType<typeof agentForUpstream>
  readonly body: Buffer
  readonly headers: OutgoingHttpHeaders
  readonly path: string
  readonly upstream?: UpstreamAddress | undefined
}

export type FailoverAttemptConfig = {
  readonly assess: Parameters<typeof replaceImageInputs>[1]
  readonly candidate: FailoverCandidate
  readonly carriesImage: boolean
  readonly clientHeaders: OutgoingHttpHeaders
  /**
   * The client's own path, used unchanged on the Anthropic floor.
   */
  readonly clientPath: string
  readonly parsed: Record<string, unknown>
}

// A rung that cannot read images gets the image degraded to an OCR text
// assessment first, so it receives a body it can answer.
async function degradedCandidateBody(
  config: FailoverAttemptConfig,
  candidateBody: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!config.candidate.degradeImage || !config.carriesImage) {
    return candidateBody
  }
  const result = await transformBodyIfImage(
    Buffer.from(JSON.stringify(candidateBody)),
    config.assess,
  )
  if (!result.transformed) {
    return candidateBody
  }
  try {
    return JSON.parse(result.body.toString('utf8')) as Record<string, unknown>
  } catch {
    // result.body was valid JSON a moment ago; treat as no transform.
    return candidateBody
  }
}

/**
 * Prepare the one request this failover rung is tried with.
 */
export async function buildFailoverAttempt(
  config: FailoverAttemptConfig,
): Promise<FailoverAttempt | undefined> {
  const { candidate, clientPath, parsed } = config
  if (
    [
      candidate.primary,
      candidate.wireModel,
      candidate.upstream.host,
      parsed['model'],
    ].some(isBlockedProviderReference)
  ) {
    return undefined
  }
  const toAnthropicFloor = candidate.primary === PROVIDER_ANTHROPIC
  let headers: OutgoingHttpHeaders = { ...config.clientHeaders }
  const copilot =
    candidate.primary === PROVIDER_COPILOT
      ? await copilotRequestHead(headers, parsed)
      : undefined
  if (candidate.primary === PROVIDER_COPILOT && !copilot) {
    return undefined
  }
  if (copilot) {
    headers = copilot.headers
  }
  const upstream = copilot?.upstream ?? candidate.upstream
  const credentialReady = toAnthropicFloor
    ? await attachAnthropicCredential(headers)
    : copilot !== undefined ||
      (await attachProviderCredential(headers, candidate.primary))
  if (!credentialReady) {
    return undefined
  }
  const converted = toAnthropicFloor
    ? parsed
    : anthropicToOpenAI(
        parsed,
        providerWireModelId(candidate.wireModel, candidate.primary),
      )
  if (candidate.primary === PROVIDER_FIREWORKS) {
    ;(converted as Record<string, unknown>)[
      'context_length_exceeded_behavior'
    ] = 'error'
  }
  const body = Buffer.from(
    JSON.stringify(await degradedCandidateBody(config, converted)),
  )
  headers['content-length'] = String(body.length)
  headers['host'] = upstreamHostHeader(upstream)
  return {
    agent: agentForUpstream(upstream),
    body,
    headers,
    upstream,
    path: toAnthropicFloor
      ? clientPath
      : (OPENAI_CHAT_PATHS[candidate.primary] ?? DEFAULT_CHAT_PATH),
  }
}
