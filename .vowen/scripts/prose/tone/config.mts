import type { ToneConfig, ToneMode, ToneSurface } from './types.mts'

export function toneModeFor(
  config: ToneConfig,
  surface: ToneSurface,
): ToneMode {
  if (
    !config.externalTransmissionAccepted ||
    config.externalTransmissionScope !== 'user'
  ) {
    return 'off'
  }
  return config.surfaces[surface] ?? 'off'
}

export function toneEnabled(config: ToneConfig, surface: ToneSurface): boolean {
  return toneModeFor(config, surface) !== 'off'
}
