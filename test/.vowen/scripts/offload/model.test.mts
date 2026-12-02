import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { PickerChoice } from '../../../../.vowen/scripts/cli/picker.mts'
import type { PickerRow } from '../../../../.vowen/scripts/ai/model/choices.mts'
import type { ServingState } from '../../../../.vowen/scripts/ai/provider/availability.mts'

interface LogEntry {
  readonly level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  readonly message: string
}

interface ModelTestMockState {
  advanceResult: string | undefined
  availabilityState: ServingState
  availabilityTable:
    | Record<string, { probedAtMs: number; up: boolean }>
    | undefined
  livePickerRows: Record<string, PickerRow[]>
  liveProviderModels: Record<string, string[]>
  logs: LogEntry[]
  modelTargets: Record<
    string,
    {
      candidates: string[]
      configured: boolean
      current: string | undefined
      id: string
      label: string
    }
  >
  scriptArgs: string[]
  selectableProviders: Record<string, boolean>
  selectCalls: Array<{
    choices: readonly PickerChoice[]
    default: string | undefined
    message: string
    pageSize: number | undefined
  }>
  selectResult: string | undefined
  selectedModels: Record<string, string>
  servingStateCalls: Array<{ name: string; table: unknown; nowMs: number }>
  writeModelSelectionCalls: Array<{
    id: string
    liveIds: readonly string[] | undefined
    provider: string
  }>
  writeModelSelectionError: Error | undefined
}

const MOCK_KEY = Symbol.for('vowen.offload.model.test.mocks')

function createDefaultState(): ModelTestMockState {
  return {
    advanceResult: 'fireworks-ai/accounts/fireworks/models/model-b',
    availabilityState: 'up',
    availabilityTable: { 'fireworks:model-a': { probedAtMs: 1000, up: true } },
    livePickerRows: {
      'fireworks-ai': [
        {
          id: 'fireworks-ai/accounts/fireworks/models/model-a',
          isDefault: true,
          label: 'model-a',
          note: 'default choice',
          selected: true,
        },
        {
          id: 'fireworks-ai/accounts/fireworks/models/model-b',
          isDefault: false,
          label: 'model-b',
          note: '',
          selected: false,
        },
      ],
      synthetic: [
        {
          id: 'synthetic/hf:zai-org/GLM-5.2',
          isDefault: true,
          label: 'GLM-5.2',
          note: 'leading',
          selected: true,
        },
      ],
    },
    liveProviderModels: {
      'fireworks-ai': [
        'fireworks-ai/accounts/fireworks/models/model-a',
        'fireworks-ai/accounts/fireworks/models/model-b',
      ],
      synthetic: ['synthetic/hf:zai-org/GLM-5.2'],
    },
    logs: [],
    modelTargets: {
      claude: {
        candidates: ['opus', 'sonnet'],
        configured: true,
        current: 'sonnet',
        id: 'claude',
        label: 'claude',
      },
      'fireworks-ai': {
        candidates: [
          'fireworks-ai/accounts/fireworks/models/model-a',
          'fireworks-ai/accounts/fireworks/models/model-b',
        ],
        configured: true,
        current: 'fireworks-ai/accounts/fireworks/models/model-a',
        id: 'fireworks-ai',
        label: 'fw',
      },
      openai: {
        candidates: ['gpt-6-luna', 'gpt-6-sol'],
        configured: true,
        current: 'gpt-6-luna',
        id: 'openai',
        label: 'codex',
      },
      synthetic: {
        candidates: ['synthetic/hf:zai-org/GLM-5.2'],
        configured: true,
        current: 'synthetic/hf:zai-org/GLM-5.2',
        id: 'synthetic',
        label: 'syn',
      },
    },
    scriptArgs: [],
    selectableProviders: {
      'fireworks-ai': true,
      openai: false,
      synthetic: true,
    },
    selectCalls: [],
    selectResult: 'fireworks-ai/accounts/fireworks/models/model-b',
    selectedModels: {
      'fireworks-ai': 'fireworks-ai/accounts/fireworks/models/model-a',
      openai: 'gpt-6-luna',
      synthetic: 'synthetic/hf:zai-org/GLM-5.2',
    },
    servingStateCalls: [],
    writeModelSelectionCalls: [],
    writeModelSelectionError: undefined,
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'offload/model.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const PROMPTS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'stdio/prompts.mts'),
).href
const MODEL_CHOICES_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/model-choices.mts'),
).href
const AVAILABILITY_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider-availability.mts'),
).href
const MODEL_TARGETS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/model-targets.mts'),
).href
const PROVIDER_MODELS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider-models.mts'),
).href

const MOCK_QUERY = '?offload-model-mock=1'

const MOCK_MODULES = new Map<string, string>([
  [
    SCRIPT_OUTPUT_URL,
    `
const s = () => globalThis[Symbol.for('vowen.offload.model.test.mocks')]
export function getScriptArgs() {
  return [...s().scriptArgs]
}
export function getScriptLogger() {
  const push = level => message => {
    s().logs.push({ level, message: String(message) })
  }
  return {
    error: push('error'),
    fail: push('fail'),
    info: push('info'),
    log: push('log'),
    success: push('success'),
    warn: push('warn'),
  }
}
`,
  ],
  [
    PROMPTS_URL,
    `
const s = () => globalThis[Symbol.for('vowen.offload.model.test.mocks')]
export async function select(config) {
  s().selectCalls.push({
    choices: config.choices,
    default: config.default,
    message: config.message,
    pageSize: config.pageSize,
  })
  return s().selectResult
}
`,
  ],
  [
    MODEL_CHOICES_URL,
    `
const s = () => globalThis[Symbol.for('vowen.offload.model.test.mocks')]
export async function livePickerRowsFor(provider) {
  return s().livePickerRows[provider] ?? []
}
export function selectedModel(provider) {
  return s().selectedModels[provider]
}
export function writeModelSelection(provider, id, liveIds) {
  if (s().writeModelSelectionError) {
    throw s().writeModelSelectionError
  }
  s().writeModelSelectionCalls.push({ id, liveIds, provider })
}
`,
  ],
  [
    AVAILABILITY_URL,
    `
const s = () => globalThis[Symbol.for('vowen.offload.model.test.mocks')]
export function readAvailabilityTable() {
  return s().availabilityTable
}
export function servingStateFor(name, table, nowMs) {
  s().servingStateCalls.push({ name, nowMs, table })
  return s().availabilityState
}
`,
  ],
  [
    MODEL_TARGETS_URL,
    `
export {
  CLAUDE_TARGET,
  isModelTargetId,
  MODEL_TARGETS,
} from '${pathToFileURL(path.join(SCRIPTS_DIR, 'ai/model-target-ids.mts')).href}'
const s = () => globalThis[Symbol.for('vowen.offload.model.test.mocks')]
export function advanceModelTarget() {
  return s().advanceResult
}
export function readModelTarget(name) {
  return s().modelTargets[name]
}
`,
  ],
  [
    PROVIDER_MODELS_URL,
    `
const s = () => globalThis[Symbol.for('vowen.offload.model.test.mocks')]
export async function listProviderModels(provider) {
  return s().liveProviderModels[provider] ?? []
}
export function providerModelIsSelectable(provider) {
  return Boolean(s().selectableProviders[provider])
}
`,
  ],
])

const hooks = registerHooks({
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
})

const {
  SCRIPT_META,
  advanceProvider,
  isGaugeProvider,
  main,
  pickProvider,
  summaryLines,
  warnIfSeatDown,
} = await import('../../../../.vowen/scripts/offload/model.mts')

describe('offload/model', () => {
  after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    hooks.deregister()
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('exports SCRIPT_META and gauge provider guard', () => {
    assert.equal(SCRIPT_META.json, 'result')
    assert.match(SCRIPT_META.describe, /offload provider/)
    assert.match(SCRIPT_META.help, /--list <provider>/)

    assert.equal(isGaugeProvider('fireworks-ai'), true)
    assert.equal(isGaugeProvider('openai'), true)
    assert.equal(isGaugeProvider('synthetic'), true)
    assert.equal(isGaugeProvider('claude'), false)
    assert.equal(isGaugeProvider('bogus'), false)
  })

  it('formats summaryLines for all gauge providers', () => {
    assert.deepEqual(summaryLines(), [
      '  fw     fireworks-ai/accounts/fireworks/models/model-a',
      '  codex  gpt-6-luna',
      '  syn    synthetic/hf:zai-org/GLM-5.2',
    ])
  })

  it('warnIfSeatDown handles non-ladder seats and up/down/unknown states', () => {
    warnIfSeatDown('claude')
    warnIfSeatDown('openai')
    assert.equal(mockState.servingStateCalls.length, 0)
    assert.deepEqual(mockState.logs, [])

    mockState.availabilityState = 'up'
    warnIfSeatDown('fireworks-ai')
    assert.equal(mockState.servingStateCalls.length, 1)
    assert.deepEqual(mockState.logs, [])

    mockState.availabilityState = 'down'
    warnIfSeatDown('fireworks-ai')
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'warn')
    assert.match(mockState.logs[0]?.message ?? '', /fw is not serving/)

    mockState.logs = []
    mockState.availabilityState = 'unknown'
    warnIfSeatDown('synthetic')
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'log')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /syn has no fresh probe on record/,
    )
  })

  it('advanceProvider handles unknown seats, empty candidate lists, and successful steps', () => {
    assert.equal(advanceProvider('unknown-seat'), 1)
    assert.equal(mockState.logs[0]?.level, 'fail')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /Unknown seat "unknown-seat"/,
    )

    mockState.logs = []
    mockState.advanceResult = undefined
    mockState.modelTargets['synthetic']!.candidates = []
    assert.equal(advanceProvider('synthetic'), 0)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'warn')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /syn has nothing to step to: 0 model\(s\) known/,
    )

    mockState.logs = []
    mockState.advanceResult = 'fireworks-ai/accounts/fireworks/models/model-b'
    assert.equal(advanceProvider('fireworks-ai'), 0)
    assert.deepEqual(mockState.logs, [
      {
        level: 'success',
        message: 'fw now runs fireworks-ai/accounts/fireworks/models/model-b',
      },
    ])
  })

  it('pickProvider validates provider, selectability, TTY, cancellation, write errors, and selection', async t => {
    assert.equal(await pickProvider('claude'), 1)
    assert.match(mockState.logs[0]?.message ?? '', /Unknown provider "claude"/)

    mockState.logs = []
    assert.equal(await pickProvider('openai'), 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /codex takes no model override/,
    )

    const originalTtyDescriptor = Object.getOwnPropertyDescriptor(
      process.stdin,
      'isTTY',
    )
    t.after(() => {
      if (originalTtyDescriptor) {
        Object.defineProperty(process.stdin, 'isTTY', originalTtyDescriptor)
      } else {
        delete (process.stdin as { isTTY?: boolean }).isTTY
      }
    })

    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: false,
    })
    mockState.logs = []
    assert.equal(await pickProvider('fireworks-ai'), 1)
    assert.match(mockState.logs[0]?.message ?? '', /No terminal to prompt on/)

    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: true,
    })

    mockState.logs = []
    mockState.selectResult = undefined
    assert.equal(await pickProvider('fireworks-ai'), 0)
    assert.equal(mockState.selectCalls.length, 1)
    assert.equal(mockState.selectCalls[0]?.pageSize, 15)
    assert.equal(mockState.selectCalls[0]?.message, 'Model for fw')
    assert.deepEqual(mockState.logs, [
      { level: 'log', message: 'fw unchanged' },
    ])

    mockState.logs = []
    mockState.selectResult = 'fireworks-ai/accounts/fireworks/models/model-b'
    mockState.writeModelSelectionError = new Error('disk read-only')
    assert.equal(await pickProvider('fireworks-ai'), 1)
    assert.deepEqual(mockState.logs, [
      { level: 'fail', message: 'disk read-only' },
    ])

    mockState.logs = []
    mockState.writeModelSelectionError = undefined
    assert.equal(await pickProvider('fireworks-ai'), 0)
    assert.deepEqual(mockState.writeModelSelectionCalls, [
      {
        id: 'fireworks-ai/accounts/fireworks/models/model-b',
        liveIds: [
          'fireworks-ai/accounts/fireworks/models/model-a',
          'fireworks-ai/accounts/fireworks/models/model-b',
        ],
        provider: 'fireworks-ai',
      },
    ])
    assert.deepEqual(mockState.logs, [
      {
        level: 'success',
        message: 'fw now runs fireworks-ai/accounts/fireworks/models/model-b',
      },
    ])
  })

  it('main handles --next, --pick, --list, --set, and default summary', async () => {
    mockState.scriptArgs = ['--next', 'fireworks-ai']
    assert.equal(await main(), 0)
    assert.equal(mockState.logs[0]?.level, 'success')

    mockState.logs = []
    mockState.scriptArgs = ['--pick', 'claude']
    assert.equal(await main(), 1)
    assert.equal(mockState.logs[0]?.level, 'fail')

    mockState.logs = []
    mockState.scriptArgs = ['--list', 'invalid']
    assert.equal(await main(), 1)
    assert.match(mockState.logs[0]?.message ?? '', /Unknown provider "invalid"/)

    mockState.logs = []
    mockState.scriptArgs = ['--list', 'fireworks-ai']
    assert.equal(await main(), 0)
    assert.equal(mockState.logs[0]?.message, 'fw:')
    assert.match(
      mockState.logs[1]?.message ?? '',
      /\* model-a \(vowen default\)/,
    )

    mockState.logs = []
    mockState.scriptArgs = ['--set', 'bad-provider', '--model', 'm']
    assert.equal(await main(), 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /Unknown provider "bad-provider"/,
    )

    mockState.logs = []
    mockState.scriptArgs = ['--set', 'fireworks-ai']
    assert.equal(await main(), 1)
    assert.match(mockState.logs[0]?.message ?? '', /No model given/)

    mockState.logs = []
    mockState.scriptArgs = ['--set', 'fireworks-ai', '--model', '']
    assert.equal(await main(), 1)
    assert.match(mockState.logs[0]?.message ?? '', /No model given/)

    mockState.logs = []
    mockState.writeModelSelectionError = new Error('blocked model')
    mockState.scriptArgs = ['--set', 'fireworks-ai', '--model', 'bad-id']
    assert.equal(await main(), 1)
    assert.deepEqual(mockState.logs, [
      { level: 'fail', message: 'blocked model' },
    ])

    mockState.logs = []
    mockState.writeModelSelectionError = undefined
    mockState.scriptArgs = [
      '--set',
      'fireworks-ai',
      '--model',
      'fireworks-ai/accounts/fireworks/models/model-b',
    ]
    assert.equal(await main(), 0)
    assert.deepEqual(mockState.writeModelSelectionCalls, [
      {
        id: 'fireworks-ai/accounts/fireworks/models/model-b',
        liveIds: [
          'fireworks-ai/accounts/fireworks/models/model-a',
          'fireworks-ai/accounts/fireworks/models/model-b',
        ],
        provider: 'fireworks-ai',
      },
    ])
    assert.deepEqual(mockState.logs, [
      {
        level: 'success',
        message: 'fw now runs fireworks-ai/accounts/fireworks/models/model-b',
      },
    ])

    mockState.logs = []
    mockState.scriptArgs = []
    assert.equal(await main(), 0)
    assert.deepEqual(
      mockState.logs.map(entry => entry.message),
      [
        'Offload models in use:',
        '  fw     fireworks-ai/accounts/fireworks/models/model-a',
        '  codex  gpt-6-luna',
        '  syn    synthetic/hf:zai-org/GLM-5.2',
        '',
        'Change one: pnpm run offload:model --pick <provider>  (--set <provider> --model <id> to script it)',
      ],
    )
  })
})
