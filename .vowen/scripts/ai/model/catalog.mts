/*
 * @file The vowen's model catalog per offload provider, and the stored
 *   selection read over it. Split out of model-choices.mts so a consumer that
 *   only needs to know WHICH model a seat runs does not pull in the code that
 *   asks a provider what it serves: that path reads a credential, which reaches
 *   vowen-lib's keychain and from there its spawn, and the statusline renderer
 *   is compiled ahead of time by perry from this graph.
 *
 *   Reads the selection table and nothing else, so this module stays a leaf.
 */

import { isBlockedProviderReference } from '../balancer/provider-policy.mts'
import { GAUGE_PROVIDERS } from '../../spend/offload.mts'
import { readOffloadModelSelection } from '../../state/db.mts'

import type { GaugeProvider } from '../../spend/offload.mts'

export interface ModelChoice {
  /**
   * The id the provider's CLI takes.
   */
  readonly id: string
  /**
   * What this model is good for, shown beside it in the picker.
   */
  readonly note: string
  /**
   * Whether this model accepts an image. Absent means it does not.
   *
   * Recorded because a request carrying an image reaches a text-only model as
   * `400 This model does not support image inputs`, and the image stays in the
   * conversation, so every following request fails the same way. The
   * ai-balancer reads this to pick a model that can describe the image instead.
   */
  readonly readsImages?: boolean | undefined
}

export interface ProviderCatalog {
  /**
   * The vowen's pick, and what it was picked for.
   */
  readonly defaultId: string
  readonly models: readonly ModelChoice[]
}

/**
 * The reachable models per provider, with the vowen's default first in intent
 * if not in order. Sourced from `opencode models`, so an id here is one that
 * actually resolves rather than one from a vendor's marketing page.
 */
export const MODEL_CATALOG: Readonly<Record<GaugeProvider, ProviderCatalog>> = {
  'fireworks-ai': {
    defaultId: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    models: [
      {
        id: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
        note: 'the default spend: general vowen work on the seat that bills first',
      },
      {
        id: 'fireworks-ai/accounts/fireworks/models/gpt-oss-120b',
        note: 'bulk text: classification, summarising',
      },
      {
        id: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
        note: 'long context or a hard reasoning pass',
      },
      {
        id: 'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
        note: 'reads images, and the cheapest vision seat: the image assessor',
        readsImages: true,
      },
    ],
  },
  // Codex runs the model its own config names; there is no per-call override,
  // so the catalog carries the one entry and the picker reads as fixed.
  // The codex-shim on :8081 wraps `codex exec` behind the OpenAI-compatible API,
  // so the balancer routes to `openai` as a loopback HTTP upstream.
  openai: {
    defaultId: 'gpt-6-luna',
    models: [
      { id: 'gpt-6-luna', note: 'low-cost default for routine work' },
      {
        id: 'gpt-6.1-terra',
        note: 'capable writing and implementation at half Sol pricing',
      },
      { id: 'gpt-6-sol', note: 'harder code and reasoning work' },
    ],
  },
  synthetic: {
    defaultId: 'synthetic/hf:openai/gpt-oss-120b',
    models: [
      {
        id: 'synthetic/hf:openai/gpt-oss-120b',
        note: 'bulk text, cheapest per request',
      },
      {
        id: 'synthetic/hf:zai-org/GLM-5.2',
        note: 'alternative general model',
      },
      {
        id: 'synthetic/hf:Qwen/Qwen3.6-27B',
        note: 'reads images: the small vision seat, personal seat',
        readsImages: true,
      },
    ],
  },
}

export function selectedModel(
  provider: GaugeProvider,
  selection: Readonly<Record<string, string>> = readModelSelection(),
): string {
  const chosen = selection[provider]
  return chosen && !isBlockedProviderReference(chosen)
    ? chosen
    : MODEL_CATALOG[provider].defaultId
}

/**
 * Read the stored selection. An absent or malformed file is an empty selection,
 * which means every provider runs its default.
 *
 * The stored id is TRUSTED, not re-validated. Validation happens once at write,
 * where the provider's live model list is in hand; re-checking here would need
 * that list on every read - a network call on the agent's hot path - and
 * without it every id outside the small hardcoded catalog would be silently
 * discarded, which is exactly how a stored choice appeared to do nothing.
 */
export function readModelSelection(): Record<string, string> {
  const stored = readOffloadModelSelection()
  const out: Record<string, string> = {}
  // Only the known providers pass through, so a stale row for a provider the
  // vowen no longer routes to cannot reach a caller.
  for (const provider of GAUGE_PROVIDERS) {
    const value = stored[provider]
    if (
      typeof value === 'string' &&
      value.length > 0 &&
      !isBlockedProviderReference(value)
    ) {
      out[provider] = value
    }
  }
  return out
}
