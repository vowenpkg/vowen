import { isBlockedProviderReference } from '../provider-policy.mts'
import { settingsObject } from '../launch/settings.mts'
import type { BalancerSettings } from '../launch/settings.mts'

export interface FilterOpenCodeModelsOptions {
  removedProviders?: ReadonlySet<string> | undefined
}

export function filterOpenCodeV1Models(
  config: BalancerSettings,
  settings: readonly BalancerSettings[],
  options: FilterOpenCodeModelsOptions = {},
): void {
  const { removedProviders = new Set<string>() } = options
  const providers = configuredOpenCodeProviders(
    config,
    settings,
    'provider',
    removedProviders,
  )
  for (const [id, provider] of providers) {
    const blocked = new Set<string>()
    for (const [modelID, value] of Object.entries(
      settingsObject(provider['models']),
    )) {
      const model = settingsObject(value)
      if (
        [
          modelID,
          model['id'],
          model['modelID'],
          model['name'],
          model['family'],
        ].some(isBlockedProviderReference)
      ) {
        blocked.add(modelID)
      }
    }
    if (!blocked.size) {
      continue
    }
    const blacklist = provider['blacklist']
    const existing = Array.isArray(blacklist)
      ? blacklist.filter((value): value is string => typeof value === 'string')
      : []
    config['provider'] = {
      ...settingsObject(config['provider']),
      [id]: {
        ...settingsObject(settingsObject(config['provider'])[id]),
        blacklist: [...new Set([...existing, ...blocked])],
      },
    }
  }
}

function configuredOpenCodeProviders(
  config: BalancerSettings,
  settings: readonly BalancerSettings[],
  key: 'provider' | 'providers',
  removedProviders: ReadonlySet<string>,
): Map<string, BalancerSettings> {
  const providers = new Map<string, BalancerSettings>()
  for (const source of [...settings, config]) {
    for (const [id, value] of Object.entries(settingsObject(source[key]))) {
      if (removedProviders.has(id)) {
        continue
      }
      const previous = providers.get(id) ?? {}
      const provider = settingsObject(value)
      providers.set(id, {
        ...previous,
        ...provider,
        models: {
          ...settingsObject(previous['models']),
          ...settingsObject(provider['models']),
        },
      })
    }
  }
  return providers
}

export function filterOpenCodeV2Models(
  config: BalancerSettings,
  settings: readonly BalancerSettings[],
  options: FilterOpenCodeModelsOptions = {},
): void {
  const { removedProviders = new Set<string>() } = options
  const providers = configuredOpenCodeProviders(
    config,
    settings,
    'providers',
    removedProviders,
  )
  for (const [id, provider] of providers) {
    const models = settingsObject(provider['models'])
    const blocked = Object.entries(models).filter(([modelID, value]) => {
      const model = settingsObject(value)
      return [
        id,
        provider['canonical'],
        modelID,
        model['id'],
        model['modelID'],
        model['name'],
        model['family'],
      ].some(isBlockedProviderReference)
    })
    if (!blocked.length) {
      continue
    }
    const inline = settingsObject(settingsObject(config['providers'])[id])
    config['providers'] = {
      ...settingsObject(config['providers']),
      [id]: {
        ...inline,
        models: {
          ...settingsObject(inline['models']),
          ...Object.fromEntries(
            blocked.map(([modelID]) => [
              modelID,
              {
                ...settingsObject(settingsObject(inline['models'])[modelID]),
                disabled: true,
              },
            ]),
          ),
        },
      },
    }
  }
}
