import { copilotModelForRequest, PROVIDER_COPILOT } from './copilot/rungs.mts'
/**
 * @file Model routing and provider credential helpers for the ai-balancer.
 *   Anthropic model ids are mapped to their role-equivalent models on the
 *   primary provider, and provider credentials are attached server-side from
 *   the OS keychain. The 400-retry body builder lives here too, because it
 *   composes routing + image transform: it degrades an image to text.
 */

import type { OutgoingHttpHeaders } from 'node:http'

import { MODEL_EQUIVALENCE } from '../model/choices.mts'
import type { replaceImageInputs } from './image/inputs.mts'
import {
  PROVIDER_ANTHROPIC,
  PROVIDER_FIREWORKS,
  PROVIDER_ODAI,
  PROVIDER_SYNTHETIC,
} from '../../spend/offload.mts'
import type { GaugeProvider } from '../../spend/offload.mts'
import {
  readCredential,
  storeCredentialCommand,
} from '../provider/credentials.mts'

import {
  isOpenCodeRung,
  openCodeModelForRole,
  PROVIDER_OPENCODE_GO,
} from './opencode-rungs.mts'

import { anthropicToOpenAI } from './anthropic/to-openai.mts'
import { primaryRequiresOpenAI } from './failover/index.mts'
import type { BalancerUpstream } from './proxy.mts'
import { providerWireModelId, transformBodyIfImage } from './proxy.mts'

/**
 * Extract the Anthropic model family from a model id. Fable, Opus, Sonnet, and
 * Haiku are the four families; anything else is not an Anthropic model and is
 * forwarded unchanged.
 */
export function anthropicModelFamily(id: string): string | undefined {
  const families = ['fable', 'opus', 'sonnet', 'haiku']
  const lower = id.toLowerCase()
  for (let i = 0, { length } = families; i < length; i += 1) {
    const family = families[i]!
    if (lower.includes(`claude-${family}`) || lower === family) {
      return family
    }
  }
  return undefined
}

/**
 * Map an Anthropic model id to its equivalent on the primary provider, via
 * MODEL_EQUIVALENCE. Returns the primary's model id, or undefined when the id
 * is not an Anthropic model. The odai seat has no catalog entry: its model is
 * whatever the local llama-server has loaded, named by ODAI_LLAMA_MODEL, and
 * llama-server serves it regardless of the id the request carries.
 */
export function mapToPrimaryModel(
  anthropicId: string,
  primary: BalancerUpstream,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (primary === PROVIDER_COPILOT) {
    return copilotModelForRequest(anthropicId, env)
  }
  if (primary === PROVIDER_ODAI) {
    return env['ODAI_LLAMA_MODEL'] ?? 'local'
  }
  const family = anthropicModelFamily(anthropicId)
  if (family === undefined) {
    return undefined
  }
  const role =
    family === 'fable'
      ? 'leading'
      : family === 'opus'
        ? 'reasoning'
        : family === 'sonnet'
          ? 'code'
          : 'fast'
  // The OpenCode seats keep their own role map: they are routable upstreams
  // rather than gauge providers, so they are absent from MODEL_EQUIVALENCE.
  const openCode = openCodeModelForRole(primary, role)
  if (openCode !== undefined) {
    return openCode
  }
  return MODEL_EQUIVALENCE[role][primary as GaugeProvider]
}

/**
 * Resolve one provider credential through the selected complete binding.
 */
function readProviderCredential(
  slot:
    | 'fireworksApiKey'
    | 'opencodeGoApiKey'
    | 'opencodeZenApiKey'
    | 'syntheticApiKey',
): Promise<string | undefined> {
  return readCredential(slot)
}

/**
 * Attach the primary provider's credential server-side, from the keychain or
 * env via the vowen's credential slots. The client's own auth header is
 * REPLACED, not complemented: on an offload rung the client sends its
 * Anthropic auth, which is the wrong credential for the upstream, and the
 * whole point of the server-side attach is that no provider secret has to
 * live in the client's settings file. A rung whose credential does not
 * resolve forwards as-is — the upstream's 401 says the same thing an invented
 * error would, and the statusline's gauge shows the rung dark. odai is
 * keyless: loopback llama-server takes no credential.
 */
export async function attachProviderCredential(
  headers: OutgoingHttpHeaders,
  primary: BalancerUpstream,
): Promise<boolean> {
  // Drop the client's own credential FIRST, before either branch attaches.
  // The client speaks to the balancer with its Anthropic auth, which is the
  // wrong key for every provider upstream, and forwarding it hands the
  // operator's Anthropic token to a third party. Stripping here rather than
  // per-branch covers all three call sites, the keyless odai rung, and the
  // credential-did-not-resolve fallback below. The Anthropic floor never
  // reaches this function: its call site is guarded by `!toAnthropicFloor`,
  // because there the client's own auth IS the right credential.
  delete headers['authorization']
  delete headers['x-api-key']
  if (primary === PROVIDER_COPILOT) {
    return false
  }
  if (primary === PROVIDER_FIREWORKS) {
    const key = await readProviderCredential('fireworksApiKey')
    if (key === undefined) {
      return false
    }
    headers['x-fireworks-api-key'] = key
    return true
  }
  if (primary === PROVIDER_SYNTHETIC) {
    const key = await readProviderCredential('syntheticApiKey')
    if (key === undefined) {
      return false
    }
    headers['authorization'] = `Bearer ${key}`
    return true
  }
  if (isOpenCodeRung(primary)) {
    const slot =
      primary === PROVIDER_OPENCODE_GO
        ? 'opencodeGoApiKey'
        : 'opencodeZenApiKey'
    const key = await readProviderCredential(slot)
    if (key === undefined) {
      return false
    }
    headers['authorization'] = `Bearer ${key}`
    return true
  }
  // odai is keyless (loopback llama-server) and the Anthropic floor never
  // reaches here, so anything else is credentialed by construction.
  return true
}

/**
 * The commands that reconnect a provider, most convenient first. Fireworks has
 * a browser sign-in that populates its own keychain slot, so an operator is
 * told about that before being asked to paste a key by hand.
 */
export function reconnectCommandsFor(primary: BalancerUpstream): string[] {
  if (primary === PROVIDER_ANTHROPIC) {
    return ['pnpm run ai-balancer:auth anthropic']
  }
  if (primary === PROVIDER_COPILOT) {
    return ['pnpm run ai-balancer:auth github-copilot']
  }
  if (primary === PROVIDER_FIREWORKS) {
    return [
      'pnpm run ai-balancer:auth fireworks-ai --method browser',
      storeCredentialCommand('fireworksApiKey'),
    ]
  }
  if (primary === PROVIDER_SYNTHETIC) {
    return [storeCredentialCommand('syntheticApiKey')]
  }
  if (isOpenCodeRung(primary)) {
    // `/connect` writes OpenCode's own auth.json, which the credential chain
    // reads, so signing in there is the shortest path and is offered first.
    return [
      'opencode /connect',
      storeCredentialCommand(
        primary === PROVIDER_OPENCODE_GO
          ? 'opencodeGoApiKey'
          : 'opencodeZenApiKey',
      ),
    ]
  }
  return []
}

/**
 * Whether an upstream error body looks like an image-inputs rejection.
 *
 * The 400-retry backstop fires only on this shape, so a 400 for any other
 * reason (a bad model id, a malformed request) surfaces untouched rather than
 * being masked by a retry that cannot help.
 */
export function looksLikeImageError(errorBody: string): boolean {
  const lower = errorBody.toLowerCase()
  return (
    lower.includes('image') &&
    (lower.includes('does not support') ||
      lower.includes('unsupported') ||
      lower.includes('not supported'))
  )
}

/**
 * Build the body for a 400-retry: the image degraded to text (an OCR
 * assessment, or a placeholder when the assessor itself fails), converted to
 * the primary's wire format, so the same model that just 400'd on the image
 * receives text it can answer. The retry targets the role-equivalent
 * `MODEL_EQUIVALENCE` model (the text-only default), which is guaranteed to
 * accept a text body.
 *
 * Returns undefined when the body cannot be rebuilt, in which case the caller
 * surfaces the original 400 untouched rather than masking it.
 */
export async function buildImageRetryBody(
  parsed: Record<string, unknown>,
  model: string | undefined,
  primary: BalancerUpstream,
  assess: Parameters<typeof replaceImageInputs>[1],
): Promise<Buffer | undefined> {
  const result = await transformBodyIfImage(
    Buffer.from(JSON.stringify(parsed)),
    assess,
  )
  if (
    primary !== PROVIDER_ANTHROPIC &&
    primaryRequiresOpenAI(primary) &&
    model
  ) {
    const primaryModel = mapToPrimaryModel(model, primary)
    if (primaryModel) {
      let substituted: Record<string, unknown>
      try {
        substituted = JSON.parse(result.body.toString('utf8'))
      } catch {
        return undefined
      }
      return Buffer.from(
        JSON.stringify(
          anthropicToOpenAI(
            substituted,
            providerWireModelId(primaryModel, primary),
          ),
        ),
      )
    }
  }
  return result.body
}
