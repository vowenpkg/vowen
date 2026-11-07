/**
 * Shared model-tier data without hook execution, provider probes, or
 * credentials.
 */

/**
 * The providers a ladder rung can point a tier at. Anthropic is the floor,
 * reached by REMOVING overrides rather than adding one, and it needs no probe
 * because the session's own auth is the credential. `openai` is reached via
 * the codex-shim loopback server (:8081) — the same OpenAI provider, accessed
 * through a CLI shim rather than a direct API key. `odai` is the on-device
 * llama-server. `fireworks` and `synthetic` are the remote HTTP offload
 * providers, reached with an API key.
 *
 * The access method (CLI shim vs API key vs native) is the classification:
 * `needs: 'credential'` = API-key provider, `needs: 'server'` = CLI-shim or
 * local-server provider (probe the shim's /health), `needs: 'none'` = the
 * anthropic floor (direct, no probe).
 */
export type RungProvider =
  | 'anthropic'
  | 'fireworks'
  | 'odai'
  | 'openai'
  | 'synthetic'

/**
 * One ladder rung: how the tier reaches a model when this rung is the answer.
 * `model` is the tier env value. For balancer rungs (synthetic, odai) the
 * value is the Anthropic family ALIAS of the tier, because the balancer maps
 * family → provider model through MODEL_EQUIVALENCE; for direct rungs it is
 * the provider's own model id.
 */
export interface LadderRung {
  readonly display: RungDisplay
  /**
   * What the setup check needs before this rung may serve. `credential`
   * needs the provider's key in the settings env or process env; `server`
   * needs odai's loopback llama-server answering; `none` is always set up.
   */
  readonly needs: 'credential' | 'none' | 'server'
  readonly model: string
  readonly provider: RungProvider
}

/**
 * The display strings a rung writes to the tier's _NAME / _DESCRIPTION
 * companions, so a fallback never mislabels the model it switched to.
 */
export interface RungDisplay {
  readonly description: string
  readonly name: string
}

export interface TierSpec {
  readonly descEnv?: string | undefined
  readonly env: string
  readonly nameEnv?: string | undefined
  readonly rungs: readonly LadderRung[]
}

const ANTHROPIC_MODEL_FAMILY: Readonly<Record<string, string>> = {
  ANTHROPIC_DEFAULT_FABLE_MODEL: 'fable',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'haiku',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'opus',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'sonnet',
  CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
}

/**
 * The catalog model id each Anthropic family alias resolves to. Claude Code
 * validates a tier env value against its own model catalog and refuses a bare
 * family token, so a rung hands it a full id. The balancer reads the family
 * back out of the id, matching `claude-<family>`, so routing through
 * MODEL_EQUIVALENCE is unaffected.
 */
export const ANTHROPIC_FAMILY_MODEL_ID: Readonly<Record<string, string>> = {
  fable: 'claude-fable-5',
  haiku: 'claude-haiku-4-5-20251001',
  opus: 'claude-opus-5',
  sonnet: 'claude-sonnet-5',
}

/**
 * The Anthropic family alias a model value carries, or undefined when the
 * value names no family. Accepts both the catalog id a rung assigns and the
 * bare alias an older settings file may still hold.
 */
export function anthropicFamilyOf(model: string): string | undefined {
  const families = Object.keys(ANTHROPIC_FAMILY_MODEL_ID)
  const lower = model.toLowerCase()
  for (let i = 0, { length } = families; i < length; i += 1) {
    const family = families[i]!
    if (lower === family || lower.startsWith(`claude-${family}`)) {
      return family
    }
  }
  return undefined
}

/**
 * The display strings for each direct-Fireworks model value a rung can
 * assign. The strings are the operator's own, lifted from their settings
 * file, so a fallback never mislabels the model it switched to.
 */
const DISPLAYS = new Map<string, RungDisplay>([
  [
    'deepseek-v4-flash',
    {
      description:
        'Fireworks serverless (DeepSeek-V4-Flash): $0.14 in / $0.28 out per Mtok ($0.028 cached in).',
      name: 'DeepSeek V4 Flash',
    },
  ],
  [
    'glm-fast-latest[1m]',
    {
      description:
        'Fireworks serverless (GLM 5.2 Fast (Latest)): $2.1 in / $6.6 out per Mtok ($0.21 cached in). Fast tier.',
      name: 'GLM 5.2 Fast (Latest)',
    },
  ],
])

function balancerDisplay(family: string, provider: string): RungDisplay {
  return {
    description: `Routed to ${provider} through the local ai-balancer while the Fireworks ideal is down; restores automatically when it serves again.`,
    name: `${family} via ${provider}`,
  }
}

function floorDisplay(family: string): RungDisplay {
  return {
    description:
      'Anthropic native subscription auth: the offload overrides are removed because every offload rung is down or not set up.',
    name: `${family} (Anthropic direct)`,
  }
}

/**
 * The model value one tier gets on one rung, with its display strings.
 */
function rungModel(
  tierEnv: string,
  provider: RungProvider,
  fireworksModel?: string | undefined,
): { display: RungDisplay; model: string } {
  const family = ANTHROPIC_MODEL_FAMILY[tierEnv] ?? 'sonnet'
  if (provider === 'fireworks' && fireworksModel !== undefined) {
    return {
      display: DISPLAYS.get(fireworksModel) ?? floorDisplay(family),
      model: fireworksModel,
    }
  }
  const model = ANTHROPIC_FAMILY_MODEL_ID[family] ?? family
  if (provider === 'synthetic') {
    return { display: balancerDisplay(family, 'Synthetic'), model }
  }
  if (provider === 'openai') {
    return {
      display: balancerDisplay(family, 'OpenAI (codex-shim)'),
      model,
    }
  }
  if (provider === 'odai') {
    return {
      display: balancerDisplay(family, 'odai (on-device)'),
      model,
    }
  }
  return { display: floorDisplay(family), model }
}

/**
 * The managed tiers and each one's ladder, ranked best-first and
 * criss-crossing providers: the Fireworks ideals, then the next best model
 * on a DIFFERENT provider, then the on-device seat, then the floor.
 */
export function tiersFor(): TierSpec[] {
  function ladder(
    env: string,
    fireworksRank: readonly string[],
    nameEnv?: string | undefined,
    descEnv?: string | undefined,
  ): TierSpec {
    const rungs: LadderRung[] = []
    for (let i = 0, { length } = fireworksRank; i < length; i += 1) {
      rungs.push({
        ...rungModel(env, 'fireworks', fireworksRank[i]!),
        needs: 'credential',
        provider: 'fireworks',
      })
    }
    rungs.push(
      {
        ...rungModel(env, 'synthetic'),
        needs: 'credential',
        provider: 'synthetic',
      },
      {
        ...rungModel(env, 'openai'),
        needs: 'server',
        provider: 'openai',
      },
      { ...rungModel(env, 'odai'), needs: 'server', provider: 'odai' },
      { ...rungModel(env, 'anthropic'), needs: 'none', provider: 'anthropic' },
    )
    return { descEnv, env, nameEnv, rungs }
  }
  return [
    ladder(
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      ['glm-fast-latest[1m]'],
      'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
      'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
    ),
    ladder(
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      ['glm-fast-latest[1m]'],
      'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
      'ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION',
    ),
    ladder(
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      ['deepseek-v4-flash', 'glm-fast-latest[1m]'],
      'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION',
    ),
    ladder(
      'ANTHROPIC_DEFAULT_FABLE_MODEL',
      ['glm-fast-latest[1m]'],
      'ANTHROPIC_DEFAULT_FABLE_MODEL_NAME',
      'ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION',
    ),
    // The subagent tier must never strand on the floor while another tier
    // sits on Fireworks: one ANTHROPIC_BASE_URL serves the whole process, so
    // a native-Anthropic alias fails under a Fireworks URL.
    ladder('CLAUDE_CODE_SUBAGENT_MODEL', [
      'deepseek-v4-flash',
      'glm-fast-latest[1m]',
    ]),
  ]
}

/**
 * Every env value the ladders can assign - a tier sitting on one of these is
 * managed; anything else is an operator override and the hook leaves it be.
 */
export function managedModelValues(tiers: readonly TierSpec[]): Set<string> {
  const out = new Set<string>()
  for (let i = 0, { length } = tiers; i < length; i += 1) {
    const rungs = tiers[i]!.rungs
    for (let j = 0, { length: count } = rungs; j < count; j += 1) {
      const { model } = rungs[j]!
      out.add(model)
      // A settings file written before the ladder emitted catalog ids still
      // holds the bare family alias. Both spellings count as managed, so that
      // tier heals to the id instead of reading as an operator's own choice.
      const family = anthropicFamilyOf(model)
      if (family !== undefined) {
        out.add(family)
      }
    }
  }
  return out
}
