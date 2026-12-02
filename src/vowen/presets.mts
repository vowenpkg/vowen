import { listAiPresets } from '../../packages/ai/presets.mts'
import { listCheckPresets } from '../../packages/check/presets.mts'
import { listFmtPresets } from '../../packages/fmt/presets.mts'
import { listLintPresets } from '../../packages/lint/presets.mts'
import { listMcpPresets } from '../../packages/mcp/presets.mts'
import { listPastaPresets } from '../../packages/pasta/presets.mts'
import { listSecPresets } from '../../packages/sec/presets.mts'
import { listShipPresets } from '../../packages/ship/presets.mts'

export const DOMAIN_PACKAGES = Object.freeze([
  '@vowen/ai',
  '@vowen/check',
  '@vowen/fmt',
  '@vowen/lint',
  '@vowen/mcp',
  '@vowen/pasta',
  '@vowen/prim',
  '@vowen/sec',
  '@vowen/ship',
])

const ALL_PRESETS = Object.freeze([
  ...listAiPresets(),
  ...listCheckPresets(),
  ...listFmtPresets(),
  ...listLintPresets(),
  ...listMcpPresets(),
  ...listPastaPresets(),
  ...listSecPresets(),
  ...listShipPresets(),
])

const PRESET_BY_ID = new Map(ALL_PRESETS.map(preset => [preset.id, preset]))

export function listDomainPresets(domain) {
  if (!domain) {
    return [...ALL_PRESETS]
  }
  return ALL_PRESETS.filter(preset => preset.domain === domain)
}

export function getDomainPreset(id) {
  return PRESET_BY_ID.get(id)
}

export function resolvePresetSelections(ids) {
  const resolved = []
  const seen = new Set()
  for (const raw of ids) {
    const id = raw.includes('/') ? raw : `${raw}/recommended`
    const preset = PRESET_BY_ID.get(id)
    if (!preset) {
      throw new Error(`Unknown Vowen preset: ${raw}`)
    }
    if (!seen.has(preset.id)) {
      seen.add(preset.id)
      resolved.push(preset)
    }
  }
  return resolved
}
