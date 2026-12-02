import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface FireconnectClaudeMockState {
  calls: SpawnCall[]
  spawnSync?: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: unknown }
}

const MOCK_KEY = Symbol.for('vowen.fireconnect-claude.test.mocks')
const mockState: FireconnectClaudeMockState = { calls: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/fireconnect/claude.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?fireconnect-claude-mock=1'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.fireconnect-claude.test.mocks')]
export function spawnSync(command, args = [], options = {}) {
  state.calls.push({ command, args, options })
  if (state.spawnSync) {
    return state.spawnSync(command, args, options)
  }
  return { status: 1, stdout: '' }
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  FIRECONNECT_BIN,
  FIRECONNECT_TIMEOUT_MS,
  listFireconnectModels,
  parseFireconnectModels,
  parseFireconnectStatus,
  readFireconnectClaudeStatus,
  restoreClaudeDefaultRoute,
  routeClaudeThroughFireworks,
} = await import('../../../../../.vowen/scripts/ai/fireconnect/claude.mts')

describe('fireconnect-claude', () => {
  beforeEach(() => {
    mockState.calls = []
    mockState.spawnSync = undefined
  })

  it('parses status payloads safely', () => {
    assert.equal(FIRECONNECT_BIN, 'fireconnect')
    assert.equal(FIRECONNECT_TIMEOUT_MS, 5000)

    assert.equal(parseFireconnectStatus(null), undefined)
    assert.equal(parseFireconnectStatus('bad'), undefined)
    assert.equal(parseFireconnectStatus({ provider: 123 }), undefined)

    assert.deepEqual(
      parseFireconnectStatus({
        provider: 'default',
        current: { main: 'sonnet' },
      }),
      { model: 'sonnet', routed: false },
    )
    assert.deepEqual(
      parseFireconnectStatus({
        provider: 'fireworks',
        current: { main: '' },
      }),
      { model: undefined, routed: true },
    )
    assert.deepEqual(
      parseFireconnectStatus({
        provider: 'fireworks',
        current: null,
      }),
      { model: undefined, routed: true },
    )
  })

  it('reads Claude status from subprocess output and handles failures', () => {
    mockState.spawnSync = () => ({
      status: 0,
      stdout: JSON.stringify({
        provider: 'fireworks',
        current: { main: 'deepseek-v3' },
      }),
    })
    assert.deepEqual(readFireconnectClaudeStatus(), {
      model: 'deepseek-v3',
      routed: true,
    })
    assert.deepEqual(mockState.calls, [
      {
        command: 'fireconnect',
        args: ['claude', 'status', '--json'],
        options: { encoding: 'utf8', timeout: 5000 },
      },
    ])

    mockState.spawnSync = () => ({ status: 1, stdout: '{}' })
    assert.equal(readFireconnectClaudeStatus(), undefined)

    mockState.spawnSync = () => ({ status: 0, stdout: null })
    assert.equal(readFireconnectClaudeStatus(), undefined)

    mockState.spawnSync = () => ({ status: 0, stdout: '{invalid' })
    assert.equal(readFireconnectClaudeStatus(), undefined)

    mockState.spawnSync = () => {
      throw new Error('ENOENT')
    }
    assert.equal(readFireconnectClaudeStatus(), undefined)
  })

  it('parses and filters model listings', () => {
    assert.equal(parseFireconnectModels(null), undefined)
    assert.equal(parseFireconnectModels({ models: 'not-an-array' }), undefined)
    assert.equal(
      parseFireconnectModels({
        models: [null, { shortId: '' }, { shortId: 'kimi-k2' }],
      }),
      undefined,
    )
    assert.deepEqual(
      parseFireconnectModels({
        models: [
          null,
          { shortId: 42 },
          { shortId: 'moonshot-v1' },
          { shortId: 'deepseek-v3' },
          { shortId: 'qwen3-coder' },
        ],
      }),
      ['deepseek-v3', 'qwen3-coder'],
    )
  })

  it('lists models from subprocess output and handles errors', () => {
    mockState.spawnSync = () => ({
      status: 0,
      stdout: JSON.stringify({ models: [{ shortId: 'deepseek-v3' }] }),
    })
    assert.deepEqual(listFireconnectModels(), ['deepseek-v3'])
    assert.deepEqual(mockState.calls[0]?.args, ['model', 'list', '--json'])

    mockState.spawnSync = () => ({ status: 1, stdout: '{}' })
    assert.equal(listFireconnectModels(), undefined)

    mockState.spawnSync = () => ({ status: 0, stdout: 'not-json' })
    assert.equal(listFireconnectModels(), undefined)
  })

  it('routes Claude through Fireworks and restores default route', () => {
    assert.equal(routeClaudeThroughFireworks('moonshot/kimi-k2'), false)
    assert.equal(mockState.calls.length, 0)

    mockState.spawnSync = () => ({ status: 0, stdout: '' })
    assert.equal(routeClaudeThroughFireworks('deepseek-v3'), true)
    assert.deepEqual(mockState.calls[0]?.args, [
      'claude',
      'on',
      '--model',
      'deepseek-v3',
      '--non-interactive',
    ])

    mockState.spawnSync = () => ({ status: 1, stdout: '' })
    assert.equal(routeClaudeThroughFireworks('deepseek-v3'), false)

    mockState.spawnSync = () => ({ status: 0, stdout: '' })
    assert.equal(restoreClaudeDefaultRoute(), true)
    assert.deepEqual(mockState.calls.at(-1)?.args, ['claude', 'off'])

    mockState.spawnSync = () => ({ status: 1, stdout: '' })
    assert.equal(restoreClaudeDefaultRoute(), false)
  })
})
