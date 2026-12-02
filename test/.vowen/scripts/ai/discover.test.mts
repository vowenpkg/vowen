import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface DiscoverMockState {
  whichSync?: ((binName: string) => string | string[] | null) | undefined
}

const MOCK_KEY = Symbol.for('vowen.ai.discover.test.mocks')
const mockState: DiscoverMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/discover.mts')).href
const WHICH_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'exe/path/which.mts'),
).href
const MOCK_QUERY = '?discover-mock=1'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.ai.discover.test.mocks')]
export function whichSync(binName) {
  if (!state.whichSync) {
    return null
  }
  return state.whichSync(binName)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === WHICH_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${WHICH_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const { discoverAiAgents, getDiscoveredAiAgents, resetAiAgentDiscoveryCache } =
  await import('../../../../.vowen/scripts/ai/discover.mts')

describe('discover', () => {
  beforeEach(() => {
    mockState.whichSync = undefined
    resetAiAgentDiscoveryCache()
  })

  it('starts with undefined cache and resets cached discovery', async () => {
    assert.equal(getDiscoveredAiAgents(), undefined)
    mockState.whichSync = binName =>
      binName === 'claude' ? '/usr/local/bin/claude' : null

    const discovered = await discoverAiAgents()
    assert.deepEqual(discovered, { claude: '/usr/local/bin/claude' })
    assert.equal(getDiscoveredAiAgents(), discovered)

    resetAiAgentDiscoveryCache()
    assert.equal(getDiscoveredAiAgents(), undefined)
  })

  it('discovers all available agents and ignores empty or non-string paths', async () => {
    const resolved: Record<string, string | string[] | null> = {
      claude: '/opt/bin/claude',
      codex: '',
      gemini: ['/opt/bin/gemini'],
      opencode: null,
    }
    mockState.whichSync = binName => resolved[binName] ?? null

    const discovered = await discoverAiAgents({
      repoRoot: '/tmp/repo',
      refresh: true,
    })
    assert.deepEqual(discovered, { claude: '/opt/bin/claude' })
    assert.deepEqual(getDiscoveredAiAgents(), { claude: '/opt/bin/claude' })
  })

  it('discovers all four known agent binaries when present', async () => {
    mockState.whichSync = binName => `/bin/${binName}`
    const discovered = await discoverAiAgents()
    assert.deepEqual(discovered, {
      claude: '/bin/claude',
      codex: '/bin/codex',
      gemini: '/bin/gemini',
      opencode: '/bin/opencode',
    })
  })
})
