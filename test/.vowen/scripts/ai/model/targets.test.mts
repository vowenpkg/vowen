import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface PickerRow {
  id: string
}

interface ModelTargetsMockState {
  claudeModels: string[]
  claudeSettingsPath: string
  claudeModel: string | undefined
  writeClaudeModelResult: boolean
  writeClaudeCalls: string[]
  fireconnectStatus: { model: string | undefined; routed: boolean } | undefined
  fireconnectModels: string[] | undefined
  restoreDefaultCalls: number
  routeFireworksCalls: string[]
  routeFireworksResult: boolean
  codexModels: string[]
  codexConfigPath: string
  codexModel: string | undefined
  writeCodexModelResult: boolean
  writeCodexCalls: string[]
  pickerRows: Record<string, PickerRow[]>
  selectedModels: Record<string, string | undefined>
  writeSelectionError: Error | undefined
  writeSelectionCalls: Array<{
    provider: string
    model: string
    candidates: readonly string[]
  }>
  selectableProviders: Record<string, boolean>
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-model-targets-test-'),
)
const MOCK_KEY = Symbol.for('vowen.model-targets.test.mocks')

function createDefaultState(): ModelTargetsMockState {
  return {
    claudeModels: ['opus', 'sonnet', 'haiku', 'fable'],
    claudeSettingsPath: path.join(tempRoot, 'missing-claude-settings.json'),
    claudeModel: 'sonnet',
    writeClaudeModelResult: true,
    writeClaudeCalls: [],
    fireconnectStatus: undefined,
    fireconnectModels: ['deepseek-v3', 'qwen-3'],
    restoreDefaultCalls: 0,
    routeFireworksCalls: [],
    routeFireworksResult: true,
    codexModels: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6-sol'],
    codexConfigPath: path.join(tempRoot, 'missing-codex-config.toml'),
    codexModel: 'gpt-6-luna',
    writeCodexModelResult: true,
    writeCodexCalls: [],
    pickerRows: {
      'fireworks-ai': [
        { id: 'fireworks/a' },
        { id: 'fireworks/b' },
        { id: 'fireworks/c' },
      ],
      synthetic: [{ id: 'synthetic/x' }, { id: 'synthetic/y' }],
    },
    selectedModels: {
      'fireworks-ai': 'fireworks/a',
      synthetic: 'synthetic/x',
    },
    writeSelectionError: undefined,
    writeSelectionCalls: [],
    selectableProviders: {
      'fireworks-ai': true,
      synthetic: true,
    },
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/model/targets.mts'),
).href
const CLAUDE_MODEL_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/claude-model.mts'),
).href
const FIRECONNECT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/fireconnect/claude.mts'),
).href
const CODEX_MODEL_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/codex-model.mts'),
).href
const MODEL_CHOICES_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/model/choices.mts'),
).href
const PROVIDER_APIS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider/apis.mts'),
).href
const MOCK_QUERY = '?model-targets-mock=1'

const MOCK_MODULES = new Map<string, string>([
  [
    CLAUDE_MODEL_URL,
    `
const s = () => globalThis[Symbol.for('vowen.model-targets.test.mocks')]
export const CLAUDE_MODELS = new Proxy([], {
  get(_, prop) {
    return Reflect.get(s().claudeModels, prop)
  },
  ownKeys() {
    return Reflect.ownKeys(s().claudeModels)
  },
  getOwnPropertyDescriptor(_, prop) {
    return Reflect.getOwnPropertyDescriptor(s().claudeModels, prop)
  },
})
export function claudeSettingsPath() { return s().claudeSettingsPath }
export function readClaudeModel() { return s().claudeModel }
export function writeClaudeModel(model) {
  s().writeClaudeCalls.push(model)
  return s().writeClaudeModelResult
}
`,
  ],
  [
    FIRECONNECT_URL,
    `
const s = () => globalThis[Symbol.for('vowen.model-targets.test.mocks')]
export function listFireconnectModels() { return s().fireconnectModels }
export function readFireconnectClaudeStatus() { return s().fireconnectStatus }
export function restoreClaudeDefaultRoute() { s().restoreDefaultCalls += 1; return true }
export function routeClaudeThroughFireworks(model) {
  s().routeFireworksCalls.push(model)
  return s().routeFireworksResult
}
`,
  ],
  [
    CODEX_MODEL_URL,
    `
const s = () => globalThis[Symbol.for('vowen.model-targets.test.mocks')]
export const CODEX_MODELS = new Proxy([], {
  get(_, prop) {
    return Reflect.get(s().codexModels, prop)
  },
  ownKeys() {
    return Reflect.ownKeys(s().codexModels)
  },
  getOwnPropertyDescriptor(_, prop) {
    return Reflect.getOwnPropertyDescriptor(s().codexModels, prop)
  },
})
export function codexConfigPath() { return s().codexConfigPath }
export function readCodexModel() { return s().codexModel }
export function writeCodexModel(model) {
  s().writeCodexCalls.push(model)
  return s().writeCodexModelResult
}
`,
  ],
  [
    MODEL_CHOICES_URL,
    `
const s = () => globalThis[Symbol.for('vowen.model-targets.test.mocks')]
export function cachedPickerRowsFor(provider) {
  return s().pickerRows[provider] ?? []
}
export function selectedModel(provider) {
  return s().selectedModels[provider]
}
export function writeModelSelection(provider, model, candidates) {
  if (s().writeSelectionError) {
    throw s().writeSelectionError
  }
  s().writeSelectionCalls.push({ provider, model, candidates })
}
`,
  ],
  [
    PROVIDER_APIS_URL,
    `
const s = () => globalThis[Symbol.for('vowen.model-targets.test.mocks')]
export function providerModelIsSelectable(provider) {
  return Boolean(s().selectableProviders[provider])
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCK_MODULES.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const baseUrl = url.endsWith(MOCK_QUERY)
      ? url.slice(0, -MOCK_QUERY.length)
      : ''
    const source = MOCK_MODULES.get(baseUrl)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  CLAUDE_TARGET,
  MODEL_TARGETS,
  advanceModelTarget,
  isModelTargetId,
  readModelTarget,
  writeModelTarget,
} = await import('../../../../../.vowen/scripts/ai/model/targets.mts')

describe('model-targets', () => {
  after(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('re-exports target ids and guard', () => {
    assert.equal(CLAUDE_TARGET, 'claude')
    assert.deepEqual(MODEL_TARGETS, [
      'claude',
      'fireworks-ai',
      'openai',
      'synthetic',
    ])
    assert.equal(isModelTargetId('claude'), true)
    assert.equal(isModelTargetId('fireworks-ai'), true)
    assert.equal(isModelTargetId('unknown'), false)
  })

  it('reads claude target with and without fireconnect status and settings file', () => {
    const unconfigured = readModelTarget('claude')
    assert.deepEqual(unconfigured, {
      candidates: ['opus', 'sonnet', 'haiku', 'fable', 'deepseek-v3', 'qwen-3'],
      configured: false,
      current: 'sonnet',
      id: 'claude',
      label: 'claude',
    })

    const settingsFile = path.join(tempRoot, 'claude-settings.json')
    writeFileSync(settingsFile, '{}', 'utf8')
    mockState.claudeSettingsPath = settingsFile
    mockState.fireconnectStatus = { model: 'deepseek-v3', routed: true }
    mockState.fireconnectModels = undefined

    const routed = readModelTarget('claude')
    assert.deepEqual(routed, {
      candidates: ['opus', 'sonnet', 'haiku', 'fable'],
      configured: true,
      current: 'deepseek-v3',
      id: 'claude',
      label: 'claude',
    })

    mockState.fireconnectStatus = { model: undefined, routed: false }
    mockState.claudeModel = 'haiku'
    assert.equal(readModelTarget('claude').current, 'haiku')
  })

  it('reads openai and API-key provider targets', () => {
    assert.deepEqual(readModelTarget('openai'), {
      candidates: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6-sol'],
      configured: false,
      current: 'gpt-6-luna',
      id: 'openai',
      label: 'codex',
    })

    const codexFile = path.join(tempRoot, 'codex-config.toml')
    writeFileSync(codexFile, 'model = "gpt-6-sol"\n', 'utf8')
    mockState.codexConfigPath = codexFile
    mockState.codexModel = 'gpt-6-sol'

    const openaiConfigured = readModelTarget('openai')
    assert.equal(openaiConfigured.configured, true)
    assert.equal(openaiConfigured.current, 'gpt-6-sol')

    assert.deepEqual(readModelTarget('fireworks-ai'), {
      candidates: ['fireworks/a', 'fireworks/b', 'fireworks/c'],
      configured: true,
      current: 'fireworks/a',
      id: 'fireworks-ai',
      label: 'fw',
    })

    mockState.selectableProviders['synthetic'] = false
    assert.deepEqual(readModelTarget('synthetic'), {
      candidates: ['synthetic/x', 'synthetic/y'],
      configured: false,
      current: 'synthetic/x',
      id: 'synthetic',
      label: 'syn',
    })
  })

  it('writes claude, openai, and API-key provider targets', () => {
    assert.equal(writeModelTarget('claude', 'opus'), true)
    assert.equal(mockState.restoreDefaultCalls, 1)
    assert.deepEqual(mockState.writeClaudeCalls, ['opus'])
    assert.deepEqual(mockState.routeFireworksCalls, [])

    mockState.writeClaudeModelResult = false
    assert.equal(writeModelTarget('claude', 'haiku'), false)

    assert.equal(writeModelTarget('claude', 'deepseek-v3'), true)
    assert.deepEqual(mockState.routeFireworksCalls, ['deepseek-v3'])

    mockState.routeFireworksResult = false
    assert.equal(writeModelTarget('claude', 'qwen-3'), false)

    assert.equal(writeModelTarget('openai', 'gpt-6.1-terra'), true)
    assert.deepEqual(mockState.writeCodexCalls, ['gpt-6.1-terra'])
    mockState.writeCodexModelResult = false
    assert.equal(writeModelTarget('openai', 'gpt-6-sol'), false)

    assert.equal(writeModelTarget('fireworks-ai', 'fireworks/b'), true)
    assert.deepEqual(mockState.writeSelectionCalls, [
      {
        provider: 'fireworks-ai',
        model: 'fireworks/b',
        candidates: ['fireworks/a', 'fireworks/b', 'fireworks/c'],
      },
    ])

    mockState.writeSelectionError = new Error('unknown model')
    assert.equal(writeModelTarget('fireworks-ai', 'invalid'), false)
  })

  it('advances model targets, wrapping around and handling edge cases', () => {
    // Fewer than 2 candidates returns undefined.
    mockState.pickerRows['synthetic'] = []
    assert.equal(advanceModelTarget('synthetic'), undefined)
    mockState.pickerRows['synthetic'] = [{ id: 'synthetic/only' }]
    assert.equal(advanceModelTarget('synthetic'), undefined)

    // Advances to next candidate and wraps at the end.
    assert.equal(advanceModelTarget('fireworks-ai'), 'fireworks/b')
    mockState.selectedModels['fireworks-ai'] = 'fireworks/c'
    assert.equal(advanceModelTarget('fireworks-ai'), 'fireworks/a')

    // Unknown or undefined current re-enters at index 0.
    mockState.selectedModels['fireworks-ai'] = 'fireworks/retired'
    assert.equal(advanceModelTarget('fireworks-ai'), 'fireworks/a')
    mockState.selectedModels['fireworks-ai'] = undefined
    assert.equal(advanceModelTarget('fireworks-ai'), 'fireworks/a')

    // Next equal to current (duplicate candidates) returns undefined.
    mockState.pickerRows['synthetic'] = [
      { id: 'synthetic/dup' },
      { id: 'synthetic/dup' },
    ]
    mockState.selectedModels['synthetic'] = 'synthetic/dup'
    assert.equal(advanceModelTarget('synthetic'), undefined)

    // Returns undefined when writeModelTarget returns false.
    mockState.writeSelectionError = new Error('write failed')
    mockState.selectedModels['fireworks-ai'] = 'fireworks/a'
    assert.equal(advanceModelTarget('fireworks-ai'), undefined)
  })
})
