import { whichSync } from '../exe/path/which.mts'
import type { AiAgentName, DiscoveredAgents } from './types.mts'

const names: readonly AiAgentName[] = ['claude', 'codex', 'gemini', 'opencode']
let cached: DiscoveredAgents | undefined

export async function discoverAiAgents(
  _options: { repoRoot?: string; refresh?: boolean } = {},
): Promise<DiscoveredAgents> {
  const found: Partial<Record<AiAgentName, string>> = {}
  for (const name of names) {
    const path = whichSync(name)
    if (typeof path === 'string' && path) {
      found[name] = path
    }
  }
  cached = found
  return found
}

export function getDiscoveredAiAgents(): DiscoveredAgents | undefined {
  return cached
}
export function resetAiAgentDiscoveryCache(): void {
  cached = undefined
}
