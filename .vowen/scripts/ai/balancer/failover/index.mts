/**
 * @file The 429/529 failover ladder: when the primary upstream returns a rate
 *   limit or overloaded status, the balancer walks the provider ladder and
 *   retries on the next serving rung. This file holds the pure functions
 *   (no I/O) that build the failover ladder and decide whether a status
 *   triggers a failover. The actual retry handler lives inline in proxy.mts's
 *   request callback because it needs the request/response streams.
 */

import {
  MODEL_EQUIVALENCE,
  modelReadsImages,
  visionEquivalentModel,
} from '../../model/choices.mts'
import {
  LADDER_PROVIDERS,
  PROVIDER_ANTHROPIC,
  PROVIDER_ODAI,
} from '../../../spend/offload.mts'
import type { GaugeProvider } from '../../../spend/offload.mts'
import type { ModelRole } from '../../model/choices.mts'

import {
  isOpenCodeRung,
  openCodeModelForRole,
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from '../opencode-rungs.mts'

import type { BalancerUpstream } from '../proxy.mts'

/**
 * The OpenCode seats, appended to the failover ladder after the gauge seats.
 *
 * They are routable upstreams, not GaugeProviders, so they never enter
 * LADDER_PROVIDERS, the array that feeds the spend gauges. Listing them here is
 * what lets an overloaded primary walk down onto a paid OpenCode rung instead
 * of running out of the ladder while Zen's Claude seats and Go's Grok/GPT seats
 * sit unused. Zen precedes Go: Zen carries real Claude, Go is the two-model
 * weak rung.
 */
const OPENCODE_LADDER_SEATS: readonly BalancerUpstream[] = [
  PROVIDER_OPENCODE_ZEN,
  PROVIDER_OPENCODE_GO,
]

/**
 * Whether the primary provider requires OpenAI-format requests. Fireworks and
 * Synthetic are OpenAI-compatible; Anthropic takes Anthropic format as-is.
 */
export function primaryRequiresOpenAI(primary: BalancerUpstream): boolean {
  return primary !== PROVIDER_ANTHROPIC
}

/**
 * Whether an upstream status code should trigger a failover to the next
 * provider in the ladder. 429 (rate limit / quota), 529 (overloaded), and
 * 403 (forbidden / entitlement tied to tier) all mean the provider is up but
 * cannot serve this request under current terms, so a different provider
 * might be able to.
 *
 * AUTH (401): NOT failover triggers — wrong credentials are broken across
 * all providers.
 *
 * BAD REQUESTS (400): NOT failover triggers — treat as client error.
 *
 * SERVER ERRORS (500/502/503): NOT failover triggers — transient, retry via
 * transport layer.
 */
export function shouldFailover(status: number): boolean {
  // Provider can't serve this request under current terms
  if (status === 429 || status === 529) {
    return true
  }
  // Rate limit on tier (HTTP 403 Forbidden)
  if (status === 403) {
    return true
  }
  // Billing/credit limit hit (HTTP 402 Payment Required)
  if (status === 402) {
    return true
  }
  // Treat everything else as unfailoverable
  return false
}

/**
 * Whether a 404 body says the rung does not serve the model it was asked for.
 *
 * Checked ONLY alongside a 404, never on its own. The model id on an offload
 * rung is one this balancer substituted, not one the caller chose, so a rung
 * that has never deployed it is a fact about the mapping rather than about the
 * request. Fireworks answers that with `404 Model not found, inaccessible,
 * and/or not deployed`, which reaches the operator as "there is an issue with
 * the selected model" and sends them to a model picker that cannot fix it.
 * Failing over walks the ladder to the Anthropic floor, which does serve the
 * caller's original model.
 *
 * Deliberately narrow: a bare 404 stays fatal, because a wrong PATH must not be
 * retried against every rung in turn.
 */
export function looksLikeModelNotFound(errorBody: string): boolean {
  const lower = errorBody.toLowerCase()
  if (!lower.includes('model')) {
    return false
  }
  return (
    lower.includes('not found') ||
    lower.includes('inaccessible') ||
    lower.includes('not deployed') ||
    lower.includes('does not exist')
  )
}

/**
 * The ordered list of providers to try when the primary 429/529s, excluding
 * the primary itself and Anthropic (the floor — it is the last resort, tried
 * only when every offload provider is rate-limited). The order mirrors the
 * model-fallback ladder: the LADDER_PROVIDERS rank, minus the current primary.
 */
export function failoverProviders(
  primary: BalancerUpstream,
): readonly BalancerUpstream[] {
  // The OpenCode seats are routable but not gauged, so they are absent from
  // LADDER_PROVIDERS. They slot in just above the Anthropic floor: an
  // overloaded primary walks down onto a paid OpenCode rung rather than
  // exhausting the ladder while Zen and Go sit idle, yet the floor stays LAST
  // because the client's own Anthropic credential is the always-serving last
  // resort.
  const gauged: BalancerUpstream[] = []
  let hasFloor = false
  for (let i = 0, { length } = LADDER_PROVIDERS; i < length; i += 1) {
    const provider = LADDER_PROVIDERS[i]! as BalancerUpstream
    if (provider === primary) {
      continue
    }
    if (provider === PROVIDER_ANTHROPIC) {
      hasFloor = true
      continue
    }
    gauged.push(provider)
  }
  const openCode: BalancerUpstream[] = []
  for (let i = 0, { length } = OPENCODE_LADDER_SEATS; i < length; i += 1) {
    const provider = OPENCODE_LADDER_SEATS[i]!
    if (provider !== primary) {
      openCode.push(provider)
    }
  }
  return hasFloor
    ? [...gauged, ...openCode, PROVIDER_ANTHROPIC]
    : [...gauged, ...openCode]
}

/**
 * One failover candidate: the provider, the wire model to send it, and
 * whether the body needs image-to-text degradation before sending.
 */
export interface FailoverCandidate {
  readonly degradeImage: boolean
  readonly model: string
  readonly primary: BalancerUpstream
  readonly upstream: { host: string; port: number }
  readonly wireModel: string
}

/**
 * Build the failover ladder for a given Anthropic model + family + image
 * presence. Each candidate is a (provider, wireModel) pair from
 * MODEL_EQUIVALENCE, with image capability matching:
 *
 * - If the request carries an image and the role-equivalent model is text-only,
 *   swap to the vision equivalent (visionEquivalentModel).
 * - If no vision seat exists on that provider, flag degradeImage so the caller
 *   OCRs the image to text before sending.
 * - If the request has no image, the role-equivalent model is used as-is.
 *   Providers that have no model for the role (MODEL_EQUIVALENCE returns
 *   undefined) are skipped.
 */
/**
 * The equivalence-table role a Claude model family maps to. Anything outside
 * the three named families is served by the fast seat.
 */
function failoverRoleForFamily(family: string): ModelRole {
  if (family === 'fable') {
    return 'leading'
  }
  if (family === 'opus') {
    return 'reasoning'
  }
  if (family === 'sonnet') {
    return 'code'
  }
  return 'fast'
}

/**
 * The model to put on the wire for one rung, plus whether the caller must OCR
 * the image first. A text-only seat swaps to its vision equivalent; a provider
 * with no vision seat degrades the image instead.
 */
function resolveFailoverWireModel(
  family: string,
  provider: BalancerUpstream,
  model: string,
  config: { carriesImage: boolean },
): { degradeImage: boolean; wireModel: string } {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!cfg.carriesImage || modelReadsImages(model)) {
    return { degradeImage: false, wireModel: model }
  }
  const vision =
    provider !== PROVIDER_ODAI
      ? visionEquivalentModel(family, provider as GaugeProvider)
      : undefined
  if (vision !== undefined) {
    return { degradeImage: false, wireModel: vision }
  }
  return { degradeImage: true, wireModel: model }
}

export function buildFailoverLadder(
  family: string,
  // This positional signature is shared verbatim with proxy.mts's call site
  // and the proxy.test.mts suite; renaming to an options bag is a cross-file
  // signature change outside this fix's file scope.
  // oxlint-disable-next-line vowen/no-boolean-trap-param -- see above
  carriesImage: boolean,
  primary: BalancerUpstream,
  upstreams: Readonly<Record<string, { host: string; port: number }>>,
  anthropicModel: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly FailoverCandidate[] {
  const role = failoverRoleForFamily(family)
  const providers = failoverProviders(primary)
  const out: FailoverCandidate[] = []
  for (let i = 0, { length } = providers; i < length; i += 1) {
    const provider = providers[i]!
    // Anthropic is the floor, and the floor is REACHED: it carries the
    // requested model unchanged (no MODEL_EQUIVALENCE hop) and its upstream
    // speaks /v1/messages natively, so the caller forwards intact rather
    // than converting. Skipping it here is what turned "synthetic is rate
    // limited" into "every provider is rate-limited" while the one seat that
    // would have served the turn sat unused.
    if (provider === PROVIDER_ANTHROPIC) {
      const anthropicUpstream = upstreams[provider]
      if (anthropicUpstream !== undefined) {
        out.push({
          degradeImage: false,
          model: anthropicModel,
          primary: provider,
          upstream: anthropicUpstream,
          wireModel: anthropicModel,
        })
      }
      continue
    }
    // The OpenCode seats keep their own role map: they are routable upstreams,
    // not gauge providers, so MODEL_EQUIVALENCE has no entry for them. The
    // proxy's failover loop already routes a non-Anthropic candidate through
    // the provider's OPENAI_CHAT_PATHS entry, which lists both OpenCode chat
    // routes, so a candidate emitted here reaches the seat with no further
    // special-casing. Both seats read images (Zen's Claude, Go's Grok/GPT), so
    // no vision swap is needed; a seat that cannot is caught by the 400-retry
    // image backstop.
    if (isOpenCodeRung(provider)) {
      const openCodeModel = openCodeModelForRole(provider, role)
      if (openCodeModel === undefined) {
        continue
      }
      const openCodeUpstream = upstreams[provider]
      if (openCodeUpstream === undefined) {
        continue
      }
      out.push({
        degradeImage: false,
        model: openCodeModel,
        primary: provider,
        upstream: openCodeUpstream,
        wireModel: openCodeModel,
      })
      continue
    }
    let model: string | undefined
    if (provider === PROVIDER_ODAI) {
      model = env['ODAI_LLAMA_MODEL'] ?? 'local'
    } else {
      model = MODEL_EQUIVALENCE[role][provider as GaugeProvider]
    }
    if (model === undefined) {
      continue
    }
    const upstream = upstreams[provider]
    if (upstream === undefined) {
      continue
    }
    const { degradeImage, wireModel } = resolveFailoverWireModel(
      family,
      provider,
      model,
      { carriesImage },
    )
    out.push({ degradeImage, model, primary: provider, upstream, wireModel })
  }
  return out
}
