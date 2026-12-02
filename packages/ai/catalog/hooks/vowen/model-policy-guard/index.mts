#!/usr/bin/env node
/*
 * UserPromptSubmit checks configured model and provider selections.
 * Pricing policy blocks suspended Claude models and fast mode.
 * Shared provider policy warns about Moonshot/Kimi configuration.
 * Routing independently rejects those providers before network requests.
 * Prompt text is not inspected. Unavailable settings fail open.
 */

import { isBlockedProviderReference } from '../../../../../../.vowen/scripts/ai/balancer/provider-policy.mts'

import { block, defineHook, notify, runHook } from '../_shared/guard.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { resolveRepoRoot } from '../_shared/repo/root.mts'
import { verdictLine } from '../_shared/verdict.mts'
import {
  bannedModelMatch,
  fastModeIsBanned,
  fastModeReason,
  isNonAnthropicRouting,
  modelSelectsFastMode,
  offloadSubstituteFor,
} from './model-policy.mts'
import {
  effectiveModelSelection,
  enabledFastModeLayer,
  readModelSettingsLayers,
} from './settings-layers.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { LayerSelection, ModelSettingsLayer } from './settings-layers.mts'

const HOOK_NAME = 'model-policy-guard'

// Where the policy data lives, named in every message so the reader can see the
// flag the verdict came from.
const POLICY_SOURCE = '.vowen/scripts/constants/model-pricing.json'

/**
 * The block message for a suspended model: which layer selected it, which flag
 * in the data refuses it, and the substitute that data points at.
 *
 * When the session routes through a non-Anthropic proxy, the substitute is the
 * offload equivalent rather than another Anthropic model — an Anthropic model
 * cannot be reached without Anthropic auth, so pointing at one would send the
 * operator in a circle.
 */
export function bannedModelMessage(
  selection: LayerSelection,
  id: string,
  substitute: string,
): string {
  // When routing through a non-Anthropic proxy, map Anthropic models to their
  // offload equivalents. The proxy chain may still reach Anthropic, but without
  // ANTHROPIC_API_KEY the auth does not work, so another Anthropic model is not
  // a runnable substitute.
  const effectiveSubstitute = isNonAnthropicRouting()
    ? offloadSubstituteFor(id)
    : substitute
  const lines = [
    '  What:   the model is out of service vowen-wide.',
    `  where:  ${selection.label} selects "${selection.value}".`,
    `  saw:    ${id} carries suspended:true in ${POLICY_SOURCE}.`,
  ]
  if (effectiveSubstitute) {
    lines.push(
      `  Wanted: ${effectiveSubstitute}.`,
      '',
      `  fix:    switch the model to ${effectiveSubstitute}, then send the prompt`,
      '          again.',
    )
  } else {
    lines.push(
      '  Wanted: a model the pricing data has not suspended.',
      '',
      `  fix:    pick a model ${POLICY_SOURCE} still prices, then send`,
      '          the prompt again.',
    )
  }
  return verdictLine(
    'block',
    HOOK_NAME,
    `"${selection.value}" is an out-of-service model\n${lines.join('\n')}`,
  )
}

/**
 * The block message for fast mode, quoting the data's own reason for the ban so
 * the reader gets the rationale and not a bare refusal.
 */
export function fastModeMessage(evidence: LayerSelection): string {
  const lines = [
    '  What:   fast mode is banned vowen-wide.',
    `  where:  ${evidence.label} sets ${evidence.value}.`,
    `  saw:    policy.fastMode is "banned" in ${POLICY_SOURCE}.`,
    '  Wanted: fast mode off in every settings layer.',
  ]
  const reason = fastModeReason()
  if (reason) {
    lines.push('', `  ${reason}`)
  }
  lines.push(
    '',
    '  fix:    turn the switch off in the layer named above, then send the',
    '          prompt again.',
  )
  return verdictLine('block', HOOK_NAME, `fast mode is on\n${lines.join('\n')}`)
}

function providerWarning(
  selection: LayerSelection | undefined,
  layers: readonly ModelSettingsLayer[],
): GuardResult {
  return isBlockedProviderReference(selection?.value) ||
    layers.some(layer => layer.blockedProvider)
    ? notify(
        'model-policy-guard: Moonshot/Kimi routing is blocked - the configured provider or model violates vowen policy.\nfix: select another provider and model.',
      )
    : undefined
}

export const check = (payload: ToolCallPayload): GuardResult => {
  // A tool payload is not this hook's surface. UserPromptSubmit carries no
  // tool_name, and the event name pins it whenever the harness supplies one.
  if (payload.tool_name !== undefined) {
    return undefined
  }
  const event = (payload as { hook_event_name?: unknown | undefined })
    .hook_event_name
  if (typeof event === 'string' && event !== 'UserPromptSubmit') {
    return undefined
  }
  const repoRoot = resolveRepoRoot(resolveProjectPath(payload.cwd))
  const layers = readModelSettingsLayers(repoRoot)
  const selection = effectiveModelSelection(layers)
  const warning = providerWarning(selection, layers)
  // When the session routes away from Anthropic, Anthropic models are not
  // actually used — the request is mapped to its non-Anthropic equivalent via
  // MODEL_EQUIVALENCE and never reaches Anthropic. The guard's job is to stop
  // spend on a suspended model, and there is no Anthropic spend to stop.
  //
  // TWO signals, either one enough, because the two routes set different env.
  // The ai-balancer names its primary provider; a session pointed straight at an
  // offload host names it in ANTHROPIC_BASE_URL and never sets the balancer var
  // at all. Checking only the balancer var blocked exactly that second case: a
  // session routed to Fireworks was told its model was out of service, over a
  // model name that describes the OFFLOAD seat rather than an Anthropic one.
  if (
    (process.env['AI_BALANCER_PRIMARY_PROVIDER'] !== undefined &&
      process.env['AI_BALANCER_PRIMARY_PROVIDER'] !== 'anthropic') ||
    isNonAnthropicRouting()
  ) {
    return warning
  }
  if (selection) {
    const banned = bannedModelMatch(selection.value)
    if (banned) {
      return block(bannedModelMessage(selection, banned.id, banned.substitute))
    }
  }
  if (!fastModeIsBanned()) {
    return warning
  }
  // A model id can carry the switch itself (`opus[fast]`), which no settings
  // key records - judge the winning selection as well as the layers.
  if (selection && modelSelectsFastMode(selection.value)) {
    return block(fastModeMessage(selection))
  }
  const fast = enabledFastModeLayer(layers)
  return fast ? block(fastModeMessage(fast)) : warning
}

export const hook = defineHook({
  bypass: ['model-policy'],
  check,
  event: 'UserPromptSubmit',
  type: 'guard',
})

void runHook(hook, import.meta.url)
