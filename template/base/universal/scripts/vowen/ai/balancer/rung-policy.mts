import {
  BLOCKED_PROVIDER_MESSAGE,
  isBlockedProviderReference,
} from './provider-policy.mts'
import { COPILOT_PAID_ENV, PROVIDER_COPILOT } from './copilot-rungs.mts'
/**
 * @file Which rungs the balancer is allowed to reach, and for what.
 *   THE FAILURE THIS PREVENTS. The ladder walks down on rate limits. Its floor
 *   was whatever still answered, which meant a session that exhausted every
 *   paid seat landed on a free training rung and kept going. That is wrong on
 *   two counts at once: the prompts feed someone's training set, and those
 *   rungs drift out of the prompt's language mid-answer - the observed symptom
 *   being a model that starts replying in Chinese. Neither is a transport
 *   error, so nothing downstream caught it and a fluent wrong-language answer
 *   streamed through as success.
 *   So the free rung is no longer a floor. It is off the general ladder
 *   entirely, and the ladder ends at the paid seats.
 *   THE ONE EXCEPTION, AND WHY IT PAYS OFF. There is a real deadlock: a
 *   broken client config is what strands a session with no paid seat, and
 *   repairing it needs a model. Refusing the free rung outright means the
 *   operator has to fix the config by hand before any agent can help, which is
 *   the deadlock this whole subsystem exists to remove. So CONFIG_REPAIR admits
 *   it, narrowly: enough to read a config, spot the gap, and hand the session
 *   back to a paid provider.
 *   The exception is deliberately hard to reach by accident. It is a purpose
 *   declared per request, never a fallback the ladder can wander into, so
 *   "everything else was rate limited" can never select it.
 */

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import {
  PROVIDER_OPENCODE_GO,
  PROVIDER_OPENCODE_ZEN,
} from './opencode-rungs.mts'

import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
} from '../../spend/offload.mts'
import { modelTrainsOnData } from '../model-training-policy.mts'

/**
 * The seats the keel pays for, and the local one.
 *
 * A paid seat bills, which is exactly why it does not train on the prompt.
 * odai is loopback llama-server: it costs nothing and sends nothing anywhere,
 * so it belongs with the paid seats rather than the free remote ones.
 */
// Constants rather than literals, listed in the ladder's own provider order.
// oxlint-disable-next-line keel/sort-set-args -- ladder order
export const PAID_PROVIDERS: ReadonlySet<string> = new Set([
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_OPENAI,
  PROVIDER_SYNTHETIC,
  // Both OpenCode seats cost money: Zen draws a prepaid balance, Go a paid
  // subscription allowance. Neither is a free rung.
  PROVIDER_OPENCODE_ZEN,
  PROVIDER_OPENCODE_GO,
])

/**
 * What a request is for. The only axis that admits a free rung.
 */
export type RungPurpose = 'config-repair' | 'general'

/**
 * The environment variable that declares a config-repair session.
 *
 * A variable rather than a heuristic: guessing that a turn "looks like config
 * repair" from its content is exactly the kind of inference an attacker or an
 * accident can satisfy, and the cost of a wrong guess is prompts on a training
 * seat.
 */
export const PURPOSE_ENV = 'AI_BALANCER_PURPOSE'

/**
 * The declared purpose, defaulting to general.
 *
 * Anything other than the exact config-repair token reads as general, so a
 * typo fails CLOSED onto the safe path.
 */
export function declaredPurpose(
  env: NodeJS.ProcessEnv = process.env,
): RungPurpose {
  return env[PURPOSE_ENV] === 'config-repair' ? 'config-repair' : 'general'
}

/**
 * A ladder entry this module can rank. Structural so failover.mts and
 * proxy.mts can both pass their own shapes through, and so this module speaks
 * ONE rung shape rather than translating between two.
 */
export interface PolicyRankable {
  readonly primary: string
  readonly wireModel: string
}

/**
 * Whether a rung is a free seat that trains on what it is sent.
 *
 * Reads the model first: a provider can serve both paid and free models, so
 * the provider alone cannot answer. A model on a provider the keel does not
 * pay for is treated as free even when its name says nothing, because an
 * unrecognised remote seat is not one to hand a prompt to on a guess.
 */
export function isFreeRung(rung: PolicyRankable): boolean {
  if (modelTrainsOnData(rung.wireModel)) {
    return true
  }
  if (rung.primary === PROVIDER_COPILOT) {
    return getEnvValue(COPILOT_PAID_ENV) !== '1'
  }
  return !PAID_PROVIDERS.has(rung.primary)
}

/**
 * Whether `purpose` may reach a free rung at all.
 */
export function admitsFreeRung(purpose: RungPurpose): boolean {
  return purpose === 'config-repair'
}

/**
 * Drop the rungs this purpose may not reach.
 *
 * A general request keeps only paid seats. Running out of those is the correct
 * end of the ladder: the caller reports every provider rate-limited, which is
 * true and actionable, instead of quietly continuing on a seat that trains.
 *
 * A config-repair request keeps everything, free rungs LAST, so even there a
 * paid seat is preferred whenever one can serve.
 */
export function filterLadderForPurpose<T extends PolicyRankable>(
  ladder: readonly T[],
  purpose: RungPurpose = declaredPurpose(),
): readonly T[] {
  const free: T[] = []
  const paid: T[] = []
  for (let i = 0, { length } = ladder; i < length; i += 1) {
    const entry = ladder[i]!
    if (
      isBlockedProviderReference(entry.primary) ||
      isBlockedProviderReference(entry.wireModel)
    ) {
      continue
    }
    if (isFreeRung(entry)) {
      free.push(entry)
    } else {
      paid.push(entry)
    }
  }
  return admitsFreeRung(purpose) ? [...paid, ...free] : paid
}

/**
 * The verdict on the rung the balancer reaches for FIRST.
 *
 * Carries the reason beside the answer so a caller can say why it rerouted
 * without re-deriving the rule.
 */
export interface PrimaryRungVerdict {
  readonly admitted: boolean
  readonly primary: string
  readonly reason: string
  readonly wireModel: string
}

/**
 * Whether the FIRST hop is a seat this purpose may use.
 *
 * THE GAP THIS CLOSES. Only the failover ladder was filtered, so the policy
 * ran only after a rate limit. The primary is read from an env pin, and a pin
 * to a free seat therefore served every turn without the policy ever being
 * asked: the one rung that answers first was the one rung nothing checked.
 *
 * A general request pinned to a free seat is rerouted, not refused. The
 * client's own paid credential is already on the request, so the Anthropic
 * floor can serve it, and refusing would strand a session whose only fault is
 * a stale pin.
 */
export function primaryRungVerdict(
  primary: string,
  wireModel: string,
  options?: { readonly purpose?: RungPurpose | undefined } | undefined,
): PrimaryRungVerdict {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const purpose = opts.purpose ?? declaredPurpose()
  if (
    isBlockedProviderReference(primary) ||
    isBlockedProviderReference(wireModel)
  ) {
    return {
      admitted: false,
      primary,
      reason: BLOCKED_PROVIDER_MESSAGE,
      wireModel,
    }
  }
  if (!isFreeRung({ primary, wireModel })) {
    return {
      admitted: true,
      primary,
      reason: `${primary} is a paid seat`,
      wireModel,
    }
  }
  if (admitsFreeRung(purpose)) {
    return {
      admitted: true,
      primary,
      reason: `purpose ${purpose} admits the free seat ${primary}`,
      wireModel,
    }
  }
  return {
    admitted: false,
    primary,
    reason:
      (primary === PROVIDER_COPILOT
        ? `${COPILOT_PAID_ENV}=1 must confirm a paid Copilot seat. `
        : '') +
      `${primary} serving ${wireModel} is a free seat, and purpose ${purpose} may not reach it. ` +
      'Falling back to the Anthropic floor, which the client already holds a paid credential for.',
    wireModel,
  }
}

/**
 * The message for a request that ran out of PAID rungs.
 *
 * Names the exception without inviting it: an operator repairing a config can
 * reach for it deliberately, and nobody reaches for it by reflex because the
 * line says what it costs.
 */
export function noPaidRungError(triedProviders: readonly string[]): string {
  const tried = triedProviders.length > 0 ? triedProviders.join(' -> ') : 'none'
  return (
    'ai-balancer ran out of PAID providers. ' +
    `Saw: a rate limit from each of ${tried}; wanted one with quota left. ` +
    'Free training rungs were not tried: they retain prompts and drift out of the ' +
    "prompt's language mid-answer. " +
    `Fix: wait for a quota window, add a provider with quota, or - only to repair a ` +
    `broken client config - re-run with ${PURPOSE_ENV}=config-repair.`
  )
}
