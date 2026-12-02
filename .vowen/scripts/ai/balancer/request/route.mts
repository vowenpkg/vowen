import { assertProviderAllowed } from '../provider-policy.mts'
import { PROVIDER_COPILOT } from '../copilot/rungs.mts'
/**
 * @file The balancer's routing decision, lifted out of the `proxy.mts` request
 *   handler so it can be exercised without a socket. Exactly three routes exist
 *   and a request takes one of them: an OpenAI OFFLOAD converts an Anthropic
 *   request to OpenAI format and sends it to the primary provider's own
 *   endpoint; an ALIAS INTACT-FORWARD sends a provider-named model to the
 *   primary's Anthropic-compatible messages endpoint with no conversion in
 *   either direction; a PASSTHROUGH heads to Anthropic's edge. The first two
 *   attach the provider credential downstream, the third must not. The image
 *   policy rides along per route: a model that reads images natively gets the
 *   body intact, a text-only seat is swapped for the comparable vision seat,
 *   and a role with no vision seat degrades the image to an OCR text assessment
 *   before it reaches the wire.
 */

import { getScriptLogger } from '../../../process/script-output.mts'

import { anthropicToOpenAI } from '../anthropic/to-openai.mts'
import { primaryRequiresOpenAI } from '../failover/index.mts'
import { mapToPrimaryModel } from '../routing.mts'
import {
  PROVIDER_MESSAGES_PATHS,
  PROVIDER_UPSTREAMS,
  providerWireModelId,
  transformBodyIfImage,
} from '../transport.mts'
import {
  modelReadsImages,
  visionEquivalentModel,
} from '../../model/choices.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
} from '../../../spend/offload.mts'

import type { replaceImageInputs } from '../image/inputs.mts'
import type { BalancerUpstream, UpstreamAddress } from '../transport.mts'
import type { GaugeProvider } from '../../../spend/offload.mts'

const scriptLogger = getScriptLogger()
const logger = { info: scriptLogger.log }

// A trailing `[..]` suffix is Claude Code's context-window marker, as in
// `glm-fast-latest[1m]`. It is not part of the provider's model id, and the
// provider 404s the bracketed form.
const CONTEXT_WINDOW_SUFFIX_PATTERN = /\[[^\]]*\]$/

/**
 * Which of the three routes a request takes. `routedToPrimary` and
 * `routedAliasToPrimary` were never both true: this is that one three-way
 * choice, named.
 */
export type BalancerRouteKind =
  | 'alias-intact'
  | 'openai-offload'
  | 'passthrough'

export type BalancerRoute = {
  readonly forwarded: Buffer
  readonly kind: BalancerRouteKind
  readonly transformed: boolean
  readonly upstream: UpstreamAddress
}

export type BalancerRouteConfig = {
  readonly assess: Parameters<typeof replaceImageInputs>[1]
  readonly body: Buffer
  readonly carriesImage: boolean
  readonly family: string | undefined
  /**
   * True when a test double injected the upstream, which outranks the route.
   */
  readonly hasInjectedUpstream: boolean
  readonly isAnthropicRequest: boolean
  readonly model: string | undefined
  readonly parsed: Record<string, unknown> | undefined
  readonly primary: BalancerUpstream
  readonly upstream: UpstreamAddress
}

/**
 * A request already known to name a model, carry JSON, and target a primary.
 */
type PrimaryBoundRouteConfig = BalancerRouteConfig & {
  readonly model: string
  readonly parsed: Record<string, unknown>
  readonly primary: Exclude<BalancerUpstream, typeof PROVIDER_ANTHROPIC>
}

// Proactive vision routing: when the request carries an image and the
// role-equivalent model is text-only, swap to the comparable vision seat on the
// same provider so the image reaches a model that can read it instead of
// 400ing.
function visionSeatModel(
  config: PrimaryBoundRouteConfig,
  roleModel: string,
): string {
  const { family, primary } = config
  if (
    !config.carriesImage ||
    modelReadsImages(roleModel) ||
    family === undefined
  ) {
    return roleModel
  }
  const visionModel = visionEquivalentModel(family, primary as GaugeProvider)
  if (visionModel === undefined) {
    return roleModel
  }
  logger.info(
    `ai-balancer: image present, swapping ${roleModel} → ${visionModel} (vision) via ${primary}`,
  )
  return visionModel
}

// No vision seat for this role on this provider: degrade the image to an OCR
// text assessment BEFORE it reaches the wire, so the text-only model receives a
// body it can answer instead of 400ing. Returns undefined when nothing changed.
async function ocrDegradedBody(
  config: PrimaryBoundRouteConfig,
  primaryModel: string,
): Promise<Record<string, unknown> | undefined> {
  if (
    !config.carriesImage ||
    modelReadsImages(primaryModel) ||
    (config.primary === PROVIDER_COPILOT && primaryModel === 'gpt-4.1')
  ) {
    return undefined
  }
  const result = await transformBodyIfImage(config.body, config.assess)
  if (!result.transformed) {
    return undefined
  }
  try {
    const working = JSON.parse(result.body.toString('utf8')) as Record<
      string,
      unknown
    >
    logger.info(
      'ai-balancer: no vision seat for this role, transformed image to a text assessment.',
    )
    return working
  } catch {
    // result.body was valid JSON a moment ago; treat as no transform.
    return undefined
  }
}

// `mapToPrimaryModel` found no Anthropic-family equivalent. When the primary
// serves an Anthropic-compatible messages endpoint the body forwards intact
// with the provider credential attached; otherwise the request goes on
// unchanged, so the image policy never runs against a model it cannot name.
function aliasFallbackRoute(config: PrimaryBoundRouteConfig): BalancerRoute {
  const { body, model, primary, upstream } = config
  if (PROVIDER_MESSAGES_PATHS[primary] === undefined) {
    return {
      forwarded: body,
      kind: 'passthrough',
      transformed: false,
      upstream,
    }
  }
  logger.info(`ai-balancer: routing alias ${model} intact via ${primary}`)
  return {
    forwarded: body,
    kind: 'alias-intact',
    transformed: false,
    upstream: PROVIDER_UPSTREAMS[primary] ?? upstream,
  }
}

// Map the Anthropic model to its equivalent on the primary and convert the
// request to OpenAI format.
async function openAIOffloadRoute(
  config: PrimaryBoundRouteConfig,
): Promise<BalancerRoute> {
  const { model, parsed, primary, upstream } = config
  const roleModel = mapToPrimaryModel(model, primary)
  if (roleModel === undefined) {
    return aliasFallbackRoute(config)
  }
  const primaryModel = visionSeatModel(config, roleModel)
  const degraded = await ocrDegradedBody(config, primaryModel)
  const wireModel = providerWireModelId(primaryModel, primary)
  const openaiBody = anthropicToOpenAI(degraded ?? parsed, wireModel)
  // Fireworks silently truncates by default, returning 200 with truncated
  // output, when the context is exceeded. Set the error behavior so the
  // balancer sees the 400 and can rewrite it for Claude Code's auto-compaction.
  // Other OpenAI-compatible providers ignore the flag.
  if (primary === PROVIDER_FIREWORKS) {
    ;(openaiBody as Record<string, unknown>)[
      'context_length_exceeded_behavior'
    ] = 'error'
  }
  if (!config.carriesImage) {
    logger.info(`ai-balancer: routing ${model} → ${wireModel} via ${primary}`)
  }
  return {
    forwarded: Buffer.from(JSON.stringify(openaiBody)),
    kind: 'openai-offload',
    transformed: degraded !== undefined,
    upstream: PROVIDER_UPSTREAMS[primary] ?? upstream,
  }
}

// A session on the ladder's provider-direct rung names a provider model
// (glm-fast-latest et al.), not an Anthropic family. Forward INTACT to the
// primary's own Anthropic-compatible endpoint, because that endpoint speaks
// /v1/messages natively. Without this route an alias session dies at
// api.anthropic.com on a model it does not know.
function aliasIntactRoute(config: PrimaryBoundRouteConfig): BalancerRoute {
  const { body, model, parsed, primary, upstream } = config
  const aliasWireModel = model.replace(CONTEXT_WINDOW_SUFFIX_PATTERN, '')
  const forwarded =
    aliasWireModel === model
      ? body
      : Buffer.from(JSON.stringify({ ...parsed, model: aliasWireModel }))
  logger.info(
    `ai-balancer: routing alias ${aliasWireModel} intact via ${primary}`,
  )
  return {
    forwarded,
    kind: 'alias-intact',
    transformed: false,
    upstream: PROVIDER_UPSTREAMS[primary] ?? upstream,
  }
}

// Anthropic primary, or a non-Anthropic request: the body heads to Anthropic's
// edge and carries no provider credential.
async function passthroughRoute(
  config: BalancerRouteConfig,
): Promise<BalancerRoute> {
  const { body, upstream } = config
  if (!config.carriesImage) {
    return {
      forwarded: body,
      kind: 'passthrough',
      transformed: false,
      upstream,
    }
  }
  if (config.primary === PROVIDER_ANTHROPIC && config.isAnthropicRequest) {
    // Real Anthropic models read images natively: forward the body intact, no
    // OCR. Substituting here would downgrade a model that can see the image
    // into one reading a caption.
    logger.info(
      `ai-balancer: image present, forwarding intact to Anthropic ${config.model}`,
    )
    return {
      forwarded: body,
      kind: 'passthrough',
      transformed: false,
      upstream,
    }
  }
  const result = await transformBodyIfImage(body, config.assess)
  if (result.transformed) {
    logger.info('ai-balancer: transformed an image input to a text assessment.')
  }
  return {
    forwarded: result.body,
    kind: 'passthrough',
    transformed: result.transformed,
    upstream,
  }
}

/**
 * Pick the route a request takes and produce the body to forward. Pure with
 * respect to the network: the only I/O is the injected image assessor, so every
 * arm is assertable offline.
 */
export async function resolveBalancerRoute(
  config: BalancerRouteConfig,
): Promise<BalancerRoute> {
  const { model, parsed, primary } = config
  assertProviderAllowed(model, primary, config.upstream.host)
  if (primary !== PROVIDER_ANTHROPIC && model !== undefined && parsed) {
    const bound: PrimaryBoundRouteConfig = { ...config, model, parsed, primary }
    if (
      primary === PROVIDER_COPILOT ||
      (config.isAnthropicRequest && primaryRequiresOpenAI(primary))
    ) {
      return await openAIOffloadRoute(bound)
    }
    if (
      !config.isAnthropicRequest &&
      !config.hasInjectedUpstream &&
      PROVIDER_MESSAGES_PATHS[primary] !== undefined
    ) {
      return aliasIntactRoute(bound)
    }
  }
  return await passthroughRoute(config)
}
