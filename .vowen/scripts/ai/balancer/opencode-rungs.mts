/*
 * @file The OpenCode Zen and Go rungs: their identity, their endpoints, and
 *   the models each role maps to.
 *   TWO PROVIDERS, NOT ONE. A single console sign-in mints both keys, but Zen
 *   is a pay-as-you-go BALANCE (auto-reloads $20 under $5) and Go is a
 *   $10/month SUBSCRIPTION metering a $60 usage allowance. Collapsing them
 *   would make "which seat billed this" unanswerable and a spent Go allowance
 *   indistinguishable from a drained Zen balance.
 *   ROUTABLE, NOT GAUGED. Both are added to `BalancerUpstream` the way
 *   `anthropic` and `odai` are: the balancer can route to them without them
 *   entering the spend-gauge tables, which are keyed by `GaugeProvider` and
 *   carry per-provider quota shapes this file has no meter for yet.
 *   MODEL SELECTION IS A POLICY OUTCOME, not a preference. The operator's rule
 *   is: no model that trains on request data, and never a model hosted in
 *   China. That rule does most of the choosing here, and the result is
 *   lopsided:
 *
 *   - Zen states its models are hosted in the US and carries real Claude models
 *     on an Anthropic-shaped endpoint, so all four roles map to Claude. A
 *     forward-intact route, no translation, same family the caller asked for.
 *   - Go carries no Claude at all. Everything except Grok 4.6 and GPT 6 Luna is
 *     a Chinese-origin open model (GLM, Qwen, MiniMax, DeepSeek, MiMo,
 *     LongCat, Hy3), and Muse Spark Contributor trains on prompts by design.
 *     Two survivors for four roles is not an oversight; it is what the policy
 *     leaves, and it is the honest reason Go is a weak rung here.
 */

/**
 * Provider ids, matching the prefixes OpenCode's own config uses
 * (`opencode/<model>` and `opencode-go/<model>`).
 */
export const PROVIDER_OPENCODE_ZEN = 'opencode' as const
export const PROVIDER_OPENCODE_GO = 'opencode-go' as const

/**
 * Both seats are served from one host; only the path prefix differs.
 */
export const OPENCODE_HOST = 'opencode.ai' as const
export const OPENCODE_PORT = 443

/**
 * The Anthropic-shaped messages path each seat serves. Zen's Claude models and
 * Go's Qwen/MiniMax models both speak `/v1/messages`, which is what lets the
 * balancer forward a request INTACT rather than converting it.
 */
export const OPENCODE_MESSAGES_PATHS: Readonly<Record<string, string>> = {
  [PROVIDER_OPENCODE_ZEN]: '/zen/v1/messages',
  [PROVIDER_OPENCODE_GO]: '/zen/go/v1/messages',
}

/**
 * The OpenAI-compatible chat path each seat serves, for a model that is not on
 * the messages route.
 */
export const OPENCODE_CHAT_PATHS: Readonly<Record<string, string>> = {
  [PROVIDER_OPENCODE_ZEN]: '/zen/v1/chat/completions',
  [PROVIDER_OPENCODE_GO]: '/zen/go/v1/chat/completions',
}

/**
 * Zen's role map. Every entry is a Claude model on Zen's Anthropic-shaped
 * endpoint: US-hosted per Zen's own privacy statement, zero-retention, and no
 * training on request data.
 */
const ZEN_BY_ROLE: Readonly<Record<string, string>> = {
  code: 'claude-sonnet-5',
  fast: 'claude-haiku-4-5',
  leading: 'claude-fable-5',
  reasoning: 'claude-opus-5',
}

/**
 * Go's role map, and the whole policy-compliant set it has.
 *
 * `grok-4.6` (xAI, US) carries the three heavier roles and `gpt-6-luna`
 * (OpenAI, US) the cheap one. Repetition here is deliberate and visible: it
 * shows Go is a two-model rung under this policy rather than pretending to a
 * spread it does not have.
 */
const GO_BY_ROLE: Readonly<Record<string, string>> = {
  code: 'grok-4.6',
  fast: 'gpt-6-luna',
  leading: 'grok-4.6',
  reasoning: 'grok-4.6',
}

/**
 * Whether `provider` is one of the OpenCode seats.
 */
export function isOpenCodeRung(provider: string): boolean {
  return provider === PROVIDER_OPENCODE_ZEN || provider === PROVIDER_OPENCODE_GO
}

/**
 * The wire model an OpenCode seat serves for `role`, or undefined when the
 * provider is not an OpenCode seat.
 *
 * Returns the BARE id. The `opencode/` and `opencode-go/` prefixes belong to
 * OpenCode's own config addressing; the seat's HTTP API lists and serves the
 * bare id, exactly as the vowen strips `fireworks-ai/` before the wire.
 */
export function openCodeModelForRole(
  provider: string,
  role: string,
): string | undefined {
  if (provider === PROVIDER_OPENCODE_ZEN) {
    return ZEN_BY_ROLE[role]
  }
  if (provider === PROVIDER_OPENCODE_GO) {
    return GO_BY_ROLE[role]
  }
  return undefined
}
