import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { BackendName } from '../../../../../.vowen/scripts/ai/backends/index.mts'

interface BackendsMockState {
  spawnSync?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        status: number | null
        stdout: string | null
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.backends.test.mocks')
const mockState: BackendsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/backends/index.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?backends-mock=1'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.backends.test.mocks')]
export function spawnSync(command, args, options) {
  if (!state.spawnSync) {
    throw new Error('Unexpected unmocked spawnSync: ' + command)
  }
  return state.spawnSync(command, args, options)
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
  BACKENDS,
  detectAvailableBackends,
  isBackendName,
  isCommandAvailable,
  resolveBackendForRole,
} = await import('../../../../../.vowen/scripts/ai/backends/index.mts')

function restoreEnvKey(
  t: { after: (fn: () => void) => void },
  key: string,
): void {
  const had = Object.prototype.hasOwnProperty.call(process.env, key)
  const prev = process.env[key]
  t.after(() => {
    if (had) {
      process.env[key] = prev
    } else {
      delete process.env[key]
    }
  })
}

describe('backends', () => {
  beforeEach(() => {
    mockState.spawnSync = undefined
  })

  it('builds argv and outMode for every backend with defaults and env overrides', t => {
    for (const key of [
      'CLAUDE_MODEL',
      'CLAUDE_EFFORT',
      'CODEX_MODEL',
      'CODEX_REASONING',
      'KIMI_MODEL',
      'OPENCODE_MODEL',
    ]) {
      restoreEnvKey(t, key)
      delete process.env[key]
    }

    assert.deepEqual(BACKENDS.claude.run('prompt', 'out'), {
      argv: [
        '--print',
        '--model',
        'claude-haiku-4-5',
        '--effort',
        'low',
        '--permission-mode',
        'dontAsk',
      ],
      outMode: 'stdout',
    })
    assert.deepEqual(BACKENDS.codex.run('prompt', 'out'), {
      argv: [
        'exec',
        '--model',
        'gpt-6-luna',
        '-c',
        'model_reasoning_effort=low',
        '--full-auto',
        '--ephemeral',
        '-o',
        'out',
        '-',
      ],
      outMode: 'file',
    })
    assert.deepEqual(BACKENDS.kimi.run('prompt', 'out'), {
      argv: ['chat', '--model', 'kimi-latest', '--no-stream'],
      outMode: 'stdout',
    })
    assert.deepEqual(BACKENDS.opencode.run('prompt', 'out'), {
      argv: ['run'],
      outMode: 'stdout',
    })

    process.env['CLAUDE_MODEL'] = 'sonnet'
    process.env['CLAUDE_EFFORT'] = 'medium'
    assert.deepEqual(BACKENDS.claude.run('prompt', 'out').argv, [
      '--print',
      '--model',
      'sonnet',
      '--effort',
      'medium',
      '--permission-mode',
      'dontAsk',
    ])

    process.env['CLAUDE_MODEL'] = 'fable'
    assert.deepEqual(BACKENDS.claude.run('prompt', 'out').argv, [
      '--print',
      '--model',
      'fable',
      '--permission-mode',
      'dontAsk',
    ])

    process.env['CLAUDE_MODEL'] = 'claude-mythos-1'
    assert.deepEqual(BACKENDS.claude.run('prompt', 'out').argv, [
      '--print',
      '--model',
      'claude-mythos-1',
      '--permission-mode',
      'dontAsk',
    ])

    process.env['CODEX_MODEL'] = 'gpt-6-sol'
    process.env['CODEX_REASONING'] = 'high'
    assert.deepEqual(BACKENDS.codex.run('prompt', 'custom-out').argv, [
      'exec',
      '--model',
      'gpt-6-sol',
      '-c',
      'model_reasoning_effort=high',
      '--full-auto',
      '--ephemeral',
      '-o',
      'custom-out',
      '-',
    ])

    process.env['KIMI_MODEL'] = 'kimi-k2'
    assert.deepEqual(BACKENDS.kimi.run('prompt', 'out').argv, [
      'chat',
      '--model',
      'kimi-k2',
      '--no-stream',
    ])

    process.env['OPENCODE_MODEL'] = 'fireworks-ai/model'
    assert.deepEqual(BACKENDS.opencode.run('prompt', 'out').argv, [
      'run',
      '--model',
      'fireworks-ai/model',
    ])
  })

  it('validates declared backend names without prototype leakage', () => {
    for (const name of ['claude', 'codex', 'kimi', 'opencode']) {
      assert.equal(isBackendName(name), true)
    }
    assert.equal(isBackendName('unknown'), false)
    assert.equal(isBackendName('__proto__'), false)
  })

  it('checks command availability via which/where and handles failures', async t => {
    const calls: Array<{ args: readonly string[] | undefined; cmd: string }> =
      []
    mockState.spawnSync = (cmd, args) => {
      calls.push({ args, cmd })
      if (args?.[0] === 'codex') {
        return { status: 0, stdout: '/usr/local/bin/codex\n' }
      }
      if (args?.[0] === 'empty') {
        return { status: 0, stdout: '' }
      }
      if (args?.[0] === 'throws') {
        throw new Error('spawnSync failure')
      }
      return { status: 1, stdout: '' }
    }

    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'darwin',
    })
    t.after(() => {
      Object.defineProperty(process, 'platform', {
        configurable: true,
        value: originalPlatform,
      })
    })

    assert.equal(await isCommandAvailable('codex'), true)
    assert.equal(await isCommandAvailable('empty'), false)
    assert.equal(await isCommandAvailable('missing'), false)
    assert.equal(await isCommandAvailable('throws'), false)
    assert.equal(calls[0]?.cmd, 'which')

    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'win32',
    })
    assert.equal(await isCommandAvailable('codex'), true)
    assert.equal(calls[4]?.cmd, 'where')
  })

  it('detects available backends using default or injected probes', async () => {
    const seen: string[] = []
    const injected = await detectAvailableBackends(async bin => {
      seen.push(bin)
      return bin === 'codex' || bin === 'kimi'
    })
    assert.deepEqual(seen.toSorted(), ['claude', 'codex', 'kimi', 'opencode'])
    assert.deepEqual([...injected].toSorted(), ['codex', 'kimi'])

    mockState.spawnSync = (_cmd, args) =>
      args?.[0] === 'claude'
        ? { status: 0, stdout: '/usr/local/bin/claude\n' }
        : { status: 1, stdout: '' }
    const defaulted = await detectAvailableBackends()
    assert.deepEqual([...defaulted], ['claude'])
  })

  it('resolves backend for role across override, preference, hybrid, and unavailable paths', () => {
    assert.deepEqual(
      resolveBackendForRole({
        available: new Set(['codex', 'opencode']),
        override: 'codex',
        preferenceOrder: ['claude'],
      }),
      { backend: 'codex', reason: 'override' },
    )

    assert.deepEqual(
      resolveBackendForRole({
        available: new Set(['codex', 'opencode']),
        override: 'claude',
        preferenceOrder: ['opencode', 'unknown' as BackendName, 'codex'],
      }),
      { backend: 'codex', overrideMissing: 'claude', reason: 'preference' },
    )

    assert.deepEqual(
      resolveBackendForRole({
        available: new Set(['kimi']),
        preferenceOrder: ['codex', 'kimi'],
      }),
      { backend: 'kimi', reason: 'preference' },
    )

    assert.deepEqual(
      resolveBackendForRole({
        available: new Set(['opencode']),
        preferenceOrder: ['opencode', 'codex'],
      }),
      { backend: undefined, reason: 'unavailable' },
    )
  })
})
