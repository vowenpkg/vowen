import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

interface LogEntry {
  readonly kind: 'fail' | 'group' | 'groupEnd' | 'substep'
  readonly message?: string
}

interface SpawnResponse {
  readonly code?: number | null
  readonly error?: Error
  readonly stderr: Buffer | string
  readonly stdout: Buffer | string
}

interface ProvidersTestMockState {
  logs: LogEntry[]
  scriptArgs: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<SpawnResponse>
}

const MOCK_KEY = Symbol.for('vowen.offload.providers.test.mocks')

function createDefaultState(): ProvidersTestMockState {
  return {
    logs: [],
    scriptArgs: [],
    spawnCalls: [],
    spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'offload/providers.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?offload-providers-mock=1'

const MOCK_MODULES = new Map<string, string>([
  [
    SCRIPT_OUTPUT_URL,
    `
const s = () => globalThis[Symbol.for('vowen.offload.providers.test.mocks')]
export function getScriptArgs() {
  return [...s().scriptArgs]
}
export function getScriptLogger() {
  return {
    error: () => {},
    fail: message => s().logs.push({ kind: 'fail', message: String(message) }),
    group: message => s().logs.push({ kind: 'group', message: String(message) }),
    groupEnd: () => s().logs.push({ kind: 'groupEnd' }),
    info: () => {},
    log: () => {},
    substep: message => s().logs.push({ kind: 'substep', message: String(message) }),
    warn: () => {},
  }
}
`,
  ],
  [
    CHILD_PROCESS_URL,
    `
const s = () => globalThis[Symbol.for('vowen.offload.providers.test.mocks')]
export async function spawn(command, args = [], options = {}) {
  s().spawnCalls.push({ args: [...args], command, options })
  const res = await s().spawnHandler(command, args, options)
  if (res.error) {
    throw res.error
  }
  return {
    code: res.code ?? 0,
    process: {},
    signal: null,
    stderr: res.stderr,
    stdout: res.stdout,
  }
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
  OFFLOAD_PROVIDERS,
  SCRIPT_META,
  authenticatedProviders,
  cliOutput,
  loginCommand,
  main,
  modelCounts,
  opencodeOutput,
  totalCostLine,
} = await import('../../../../.vowen/scripts/offload/providers.mts')

describe('offload/providers', () => {
  after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    hooks.deregister()
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('exports provider definitions and SCRIPT_META', () => {
    assert.deepEqual(
      OFFLOAD_PROVIDERS.map(provider => provider.id),
      ['fireworks', 'synthetic', 'anthropic', 'openai'],
    )
    assert.equal(SCRIPT_META.json, 'result')
    assert.match(SCRIPT_META.describe, /offloaded/)
    assert.match(SCRIPT_META.help, /--require a,b/)
  })

  it('cliOutput and opencodeOutput combine stdout/stderr and handle empty or failed spawns', async () => {
    mockState.spawnHandler = async () => ({
      stderr: 'Logged in using ChatGPT',
      stdout: '',
    })
    const codexOut = await cliOutput('codex', ['login', 'status'])
    assert.equal(codexOut, '\nLogged in using ChatGPT')
    assert.deepEqual(mockState.spawnCalls[0], {
      args: ['login', 'status'],
      command: 'codex',
      options: { stdioString: true },
    })

    mockState.spawnHandler = async () => ({
      stderr: '   \n ',
      stdout: '  ',
    })
    assert.equal(await opencodeOutput(['auth', 'list']), undefined)
    assert.equal(mockState.spawnCalls[1]?.command, 'opencode')
    assert.deepEqual(mockState.spawnCalls[1]?.args, ['auth', 'list'])

    mockState.spawnHandler = async () => ({
      stderr: Buffer.from('err-buf'),
      stdout: Buffer.from('out-buf'),
    })
    assert.equal(await cliOutput('opencode', ['models']), undefined)

    mockState.spawnHandler = async () => ({
      error: new Error('ENOENT'),
      stderr: '',
      stdout: '',
    })
    assert.equal(await opencodeOutput(['stats']), undefined)
  })

  it('authenticatedProviders matches opencode and codex outputs case-insensitively', () => {
    const found = authenticatedProviders(
      'Fireworks (api)\nSYNTHETIC (api)',
      'Logged In Using ChatGPT',
    )
    assert.deepEqual(found, new Set(['fireworks', 'synthetic', 'openai']))

    assert.deepEqual(authenticatedProviders('none'), new Set())
    assert.deepEqual(
      authenticatedProviders('custom-cred', '', [
        {
          cli: 'opencode',
          credentialLabel: 'custom-cred',
          id: 'custom',
          modelPrefix: 'custom/',
        },
      ]),
      new Set(['custom']),
    )
  })

  it('modelCounts tallies prefixed models and skips empty prefixes', () => {
    const counts = modelCounts(
      ['  fireworks-ai/a  ', 'fireworks-ai/b', 'synthetic/x', 'other/z'].join(
        '\n',
      ),
    )
    assert.equal(counts.get('fireworks'), 2)
    assert.equal(counts.get('synthetic'), 1)
    assert.equal(counts.get('anthropic'), 0)
    assert.equal(counts.get('openai'), 0)
  })

  it('loginCommand chooses device auth for codex and provider login for opencode', () => {
    assert.equal(loginCommand('openai'), 'codex login --device-auth')
    assert.equal(loginCommand('fireworks'), 'opencode auth login -p fireworks')
    assert.equal(loginCommand('unknown'), 'opencode auth login -p unknown')
  })

  it('totalCostLine extracts cost row with box-drawing chars stripped', () => {
    assert.equal(
      totalCostLine('┌──────────┐\n│ Total Cost   $12.34 │\n└──────────┘'),
      'Total Cost $12.34',
    )
    assert.equal(totalCostLine('Sessions: 3\nTokens: 100'), undefined)
  })

  it('main handles Promise.all errors and missing opencode binary', async () => {
    const originalAll = Promise.all
    mock.method(Promise, 'all', async () => {
      throw new Error('spawn exploded')
    })
    let exitCode = 0
    try {
      exitCode = await main()
    } finally {
      mock.restoreAll()
      assert.equal(Promise.all, originalAll)
    }
    assert.equal(exitCode, 1)
    assert.deepEqual(mockState.logs, [
      {
        kind: 'fail',
        message: 'Could not ask opencode about its providers: spawn exploded',
      },
    ])

    mockState.logs = []
    mockState.spawnHandler = async () => ({ stderr: '', stdout: '' })
    assert.equal(await main(), 1)
    assert.equal(mockState.logs[0]?.kind, 'fail')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /No offload path on this machine/,
    )
  })

  it('main reports provider readiness, optional cost, and --require checks', async () => {
    mockState.spawnHandler = async (command, args) => {
      if (command === 'codex') {
        return { stderr: 'Logged in using ChatGPT', stdout: '' }
      }
      if (args[0] === 'auth') {
        return { stderr: '', stdout: 'fireworks\n' }
      }
      if (args[0] === 'models') {
        return {
          stderr: '',
          stdout: 'fireworks-ai/model-1\nfireworks-ai/model-2\n',
        }
      }
      if (args[0] === 'stats') {
        return { stderr: '', stdout: '│ Total Cost   $0.42 │\n' }
      }
      return { stderr: '', stdout: '' }
    }

    mockState.scriptArgs = ['--require', 'fireworks, openai']
    assert.equal(await main(), 0)
    assert.deepEqual(mockState.logs, [
      { kind: 'group', message: 'offload providers' },
      { kind: 'substep', message: 'fireworks: ready, 2 model(s)' },
      {
        kind: 'substep',
        message: 'synthetic: no credential — opencode auth login -p synthetic',
      },
      {
        kind: 'substep',
        message: 'anthropic: no credential — opencode auth login -p anthropic',
      },
      { kind: 'substep', message: 'openai: ready' },
      { kind: 'substep', message: 'offloaded so far: Total Cost $0.42' },
      { kind: 'groupEnd' },
    ])

    mockState.logs = []
    mockState.scriptArgs = ['--require', 'fireworks,synthetic,anthropic']
    mockState.spawnHandler = async (command, args) => {
      if (command === 'codex') {
        return { stderr: '', stdout: '' }
      }
      if (args[0] === 'auth') {
        return { stderr: '', stdout: 'fireworks\n' }
      }
      if (args[0] === 'stats') {
        return { stderr: '', stdout: 'no cost line' }
      }
      return { stderr: '', stdout: '' }
    }

    assert.equal(await main(), 2)
    assert.equal(mockState.logs.at(-1)?.kind, 'fail')
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Required offload provider\(s\) not authenticated: synthetic, anthropic\./,
    )
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Fix: opencode auth login -p synthetic && opencode auth login -p anthropic/,
    )
  })
})
