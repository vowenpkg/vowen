import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface SpawnSyncCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface RuntimeMockState {
  nextSpawnHandlers: Array<
    () => {
      hasStdin?: boolean
      reject?: unknown
      resolve?: {
        code?: number | undefined
        stderr?: string | undefined
        stdout?: string | undefined
      }
      stdinChunks: string[]
    }
  >
  spawnCalls: SpawnCall[]
  spawnSyncHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number; stderr: string; stdout: string }
  spawnSyncCalls: SpawnSyncCall[]
}

const MOCK_KEY = Symbol.for('vowen.test.aiLintFixRuntimeMocks')
const mockState: RuntimeMockState = {
  nextSpawnHandlers: [],
  spawnCalls: [],
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 1, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ai-lint-fix-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFixRuntimeMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            const handler = state.nextSpawnHandlers.shift()
            if (!handler) {
              throw new Error('Unexpected spawn call in test')
            }
            const spec = handler()
            const promise = spec.reject !== undefined
              ? Promise.reject(spec.reject)
              : Promise.resolve(spec.resolve ?? { code: 0, stdout: '', stderr: '' })
            const childProcess = spec.hasStdin === false
              ? {}
              : {
                  stdin: {
                    end(chunk) {
                      if (chunk !== undefined) {
                        spec.stdinChunks.push(String(chunk))
                      }
                    },
                  },
                }
            Object.defineProperty(promise, 'process', { value: childProcess })
            return promise
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/ai-lint-fix/runtime.mts') &&
      specifier === '../process/child-process.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:ai-lint-fix-child-process',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  AI_PROFILE,
  AI_TIER,
  buildArgs,
  discoverAiAgents,
  isSpawnError,
  pickAgent,
  safeDeleteTempDirectory,
  spawnAiAgent,
} = await import('../../../../.vowen/scripts/ai-lint-fix/runtime.mts')

function resetMocks() {
  mockState.nextSpawnHandlers = []
  mockState.spawnCalls = []
  mockState.spawnSyncCalls = []
  mockState.spawnSyncHandler = () => ({ status: 1, stderr: '', stdout: '' })
}

test('AI_TIER and AI_PROFILE expose expected constants', () => {
  assert.deepEqual(AI_TIER, {
    haiku: { effort: 'low', model: 'claude-haiku-4-5' },
    opus: { effort: 'high', model: 'claude-opus-4-8' },
    sonnet: { effort: 'medium', model: 'claude-sonnet-4-6' },
  })
  assert.deepEqual(AI_PROFILE, {
    edit: {
      allow: [],
      disallow: ['Agent', 'Bash', 'WebFetch', 'WebSearch', 'Write'],
      permissionMode: 'acceptEdits',
      tools: ['Edit', 'Glob', 'Grep', 'Read'],
    },
  })
})

test('isSpawnError identifies Error objects with spawn metadata', () => {
  assert.equal(isSpawnError(undefined), false)
  assert.equal(isSpawnError({ code: 'ENOENT' }), false)
  assert.equal(isSpawnError(new Error('plain error')), false)
  assert.equal(
    isSpawnError(Object.assign(new Error('undef code'), { code: undefined })),
    false,
  )
  assert.equal(
    isSpawnError(Object.assign(new Error('num syscall'), { syscall: 123 })),
    false,
  )

  assert.equal(
    isSpawnError(Object.assign(new Error('with code'), { code: 'ENOENT' })),
    true,
  )
  assert.equal(
    isSpawnError(Object.assign(new Error('with errno'), { errno: -2 })),
    true,
  )
  assert.equal(
    isSpawnError(
      Object.assign(new Error('with syscall'), { syscall: 'spawn' }),
    ),
    true,
  )
})

test('discoverAiAgents probes PATH using which on POSIX and where on win32', t => {
  resetMocks()
  mockState.spawnSyncHandler = (_command, args) => {
    const agent = args[0]
    if (agent === 'claude') {
      return {
        status: 0,
        stderr: '',
        stdout: '  /usr/local/bin/claude  \n/other/claude\n',
      }
    }
    if (agent === 'gemini') {
      return {
        status: 0,
        stderr: '',
        stdout: '   \n',
      }
    }
    return { status: 1, stderr: 'not found', stdout: '' }
  }

  const found = discoverAiAgents()
  assert.deepEqual(found, { claude: '/usr/local/bin/claude' })
  assert.equal(
    mockState.spawnSyncCalls.every(
      call =>
        call.command === (process.platform === 'win32' ? 'where' : 'which'),
    ),
    true,
  )

  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  t.after(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'win32',
  })

  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'codex'
      ? { status: 0, stderr: '', stdout: 'C:\\tools\\codex.exe\r\n' }
      : { status: 1, stderr: '', stdout: '' }

  const winFound = discoverAiAgents()
  assert.deepEqual(winFound, { codex: 'C:\\tools\\codex.exe' })
  assert.equal(
    mockState.spawnSyncCalls.every(call => call.command === 'where'),
    true,
  )
})

test('pickAgent respects requested agent, fallback priority, and missing-CLI errors', async () => {
  resetMocks()
  mockState.spawnSyncHandler = (_command, args) => {
    if (args[0] === 'codex' || args[0] === 'gemini') {
      return { status: 0, stderr: '', stdout: `/bin/${args[0]}\n` }
    }
    return { status: 1, stderr: '', stdout: '' }
  }

  assert.equal(await pickAgent('gemini', '/repo'), 'gemini')
  assert.equal(await pickAgent(undefined, '/repo'), 'codex')
  await assert.rejects(
    pickAgent('claude', '/repo'),
    /Requested AI agent "claude" is not on PATH\./,
  )

  resetMocks()
  await assert.rejects(
    pickAgent(undefined, '/repo'),
    /No AI agent CLI on PATH for \/repo\./,
  )
})

test('buildArgs formats flags for claude, codex, gemini, and opencode', () => {
  const base = {
    cwd: '/workspace/repo',
    effort: 'medium' as const,
    model: 'test-model',
    prompt: 'Fix lint',
  }

  assert.deepEqual(buildArgs('claude', base), [
    '--print',
    '--permission-mode',
    'acceptEdits',
    '--add-dir',
    '/workspace/repo',
    '--model',
    'test-model',
    '--effort',
    'medium',
    '--allowedTools',
    'Edit',
    'Glob',
    'Grep',
    'Read',
    '--disallowedTools',
    'Agent',
    'Bash',
    'WebFetch',
    'WebSearch',
    'Write',
  ])

  assert.deepEqual(buildArgs('codex', base), [
    '--print',
    '--model',
    'test-model',
    '-c',
    'model_reasoning_effort=medium',
    '--tools',
    'Edit,Glob,Grep,Read',
    '--disallow-tools',
    'Agent,Bash,WebFetch,WebSearch,Write',
    '--cwd',
    '/workspace/repo',
  ])

  assert.deepEqual(buildArgs('codex', { ...base, effort: 'max' }), [
    '--print',
    '--model',
    'test-model',
    '-c',
    'model_reasoning_effort=xhigh',
    '--tools',
    'Edit,Glob,Grep,Read',
    '--disallow-tools',
    'Agent,Bash,WebFetch,WebSearch,Write',
    '--cwd',
    '/workspace/repo',
  ])

  assert.deepEqual(buildArgs('gemini', base), [
    '--no-interactive',
    '--workspace',
    '/workspace/repo',
    '--model',
    'test-model',
    '--allowed-tools',
    'Edit,Glob,Grep,Read',
    '--denied-tools',
    'Agent,Bash,WebFetch,WebSearch,Write',
  ])

  assert.deepEqual(buildArgs('opencode', base), [
    '--print',
    '--cwd',
    '/workspace/repo',
    '--model',
    'test-model',
    '--tools',
    'Edit,Glob,Grep,Read',
    '--no-tools',
    'Agent,Bash,WebFetch,WebSearch,Write',
  ])
})

test('spawnAiAgent handles success, spawn errors, non-spawn errors, and overloaded retries', async t => {
  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'claude'
      ? { status: 0, stderr: '', stdout: '/bin/claude\n' }
      : { status: 1, stderr: '', stdout: '' }

  const stdinWrites: string[] = []
  mockState.nextSpawnHandlers.push(() => ({
    resolve: { code: 0, stderr: '', stdout: 'done' },
    stdinChunks: stdinWrites,
  }))

  const okResult = await spawnAiAgent({
    cwd: '/repo',
    effort: 'low',
    env: { CUSTOM_FLAG: '1' },
    model: AI_TIER.haiku.model,
    prompt: 'Fix file',
    timeoutMs: 1000,
  })
  assert.deepEqual(okResult, { exitCode: 0, stderr: '', stdout: 'done' })
  assert.deepEqual(stdinWrites, ['Fix file'])
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(
    (mockState.spawnCalls[0]!.options.env as Record<string, string>)
      .CUSTOM_FLAG,
    '1',
  )

  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'claude'
      ? { status: 0, stderr: '', stdout: '/bin/claude\n' }
      : { status: 1, stderr: '', stdout: '' }
  mockState.nextSpawnHandlers.push(() => ({
    hasStdin: false,
    resolve: {},
    stdinChunks: [],
  }))
  const defaultCompleted = await spawnAiAgent({
    cwd: '/repo',
    effort: 'low',
    env: {},
    model: AI_TIER.haiku.model,
    prompt: 'Prompt',
    timeoutMs: 500,
  })
  assert.deepEqual(defaultCompleted, { exitCode: 0, stderr: '', stdout: '' })

  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'claude'
      ? { status: 0, stderr: '', stdout: '/bin/claude\n' }
      : { status: 1, stderr: '', stdout: '' }
  mockState.nextSpawnHandlers.push(() => ({
    reject: Object.assign(new Error('exit 2'), {
      code: 2,
      stderr: 'bad',
      stdout: 'out',
    }),
    stdinChunks: [],
  }))
  const numericSpawnErr = await spawnAiAgent({
    cwd: '/repo',
    effort: 'low',
    env: {},
    model: AI_TIER.haiku.model,
    prompt: 'Prompt',
    timeoutMs: 500,
  })
  assert.deepEqual(numericSpawnErr, {
    exitCode: 2,
    stderr: 'bad',
    stdout: 'out',
  })

  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'claude'
      ? { status: 0, stderr: '', stdout: '/bin/claude\n' }
      : { status: 1, stderr: '', stdout: '' }
  mockState.nextSpawnHandlers.push(() => ({
    reject: Object.assign(new Error('timed out'), {
      code: 'ETIMEDOUT',
    }),
    stdinChunks: [],
  }))
  const stringCodeSpawnErr = await spawnAiAgent({
    cwd: '/repo',
    effort: 'low',
    env: {},
    model: AI_TIER.haiku.model,
    prompt: 'Prompt',
    timeoutMs: 500,
  })
  assert.deepEqual(stringCodeSpawnErr, {
    exitCode: 1,
    stderr: '',
    stdout: '',
  })

  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'claude'
      ? { status: 0, stderr: '', stdout: '/bin/claude\n' }
      : { status: 1, stderr: '', stdout: '' }
  mockState.nextSpawnHandlers.push(() => ({
    reject: 'unexpected non-error',
    stdinChunks: [],
  }))
  const genericErr = await spawnAiAgent({
    cwd: '/repo',
    effort: 'low',
    env: {},
    model: AI_TIER.haiku.model,
    prompt: 'Prompt',
    timeoutMs: 500,
  })
  assert.deepEqual(genericErr, {
    exitCode: 1,
    stderr: 'unexpected non-error',
    stdout: '',
  })

  const delays: number[] = []
  const origSetTimeout = globalThis.setTimeout
  const setTimeoutMock = t.mock.method(
    globalThis,
    'setTimeout',
    (fn: (...args: unknown[]) => void, delay?: number, ...rest: unknown[]) => {
      if (typeof delay === 'number' && delay >= 5000) {
        delays.push(delay)
        queueMicrotask(() => fn(...rest))
        return 0 as unknown as ReturnType<typeof setTimeout>
      }
      return origSetTimeout(fn, delay, ...rest)
    },
  )
  t.after(() => setTimeoutMock.mock.restore())

  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'claude'
      ? { status: 0, stderr: '', stdout: '/bin/claude\n' }
      : { status: 1, stderr: '', stdout: '' }
  mockState.nextSpawnHandlers.push(
    () => ({
      resolve: { code: 1, stderr: 'API overloaded', stdout: '' },
      stdinChunks: [],
    }),
    () => ({
      resolve: { code: 1, stderr: '', stdout: 'Overloaded again' },
      stdinChunks: [],
    }),
    () => ({
      resolve: { code: 0, stderr: '', stdout: 'recovered' },
      stdinChunks: [],
    }),
  )
  const retryResult = await spawnAiAgent({
    cwd: '/repo',
    effort: 'medium',
    env: {},
    model: AI_TIER.sonnet.model,
    prompt: 'Prompt',
    timeoutMs: 500,
  })
  assert.deepEqual(retryResult, {
    exitCode: 0,
    stderr: '',
    stdout: 'recovered',
  })
  assert.deepEqual(delays, [5000, 15_000])

  delays.length = 0
  resetMocks()
  mockState.spawnSyncHandler = (_command, args) =>
    args[0] === 'claude'
      ? { status: 0, stderr: '', stdout: '/bin/claude\n' }
      : { status: 1, stderr: '', stdout: '' }
  mockState.nextSpawnHandlers.push(
    () => ({
      resolve: { code: 1, stderr: 'overloaded 1', stdout: '' },
      stdinChunks: [],
    }),
    () => ({
      resolve: { code: 1, stderr: 'overloaded 2', stdout: '' },
      stdinChunks: [],
    }),
    () => ({
      resolve: { code: 1, stderr: 'overloaded 3', stdout: '' },
      stdinChunks: [],
    }),
  )
  const exhausted = await spawnAiAgent({
    cwd: '/repo',
    effort: 'medium',
    env: {},
    model: AI_TIER.sonnet.model,
    prompt: 'Prompt',
    timeoutMs: 500,
  })
  assert.deepEqual(exhausted, {
    exitCode: 1,
    stderr: 'overloaded 3',
    stdout: '',
  })
  assert.deepEqual(delays, [5000, 15_000])
})

test('safeDeleteTempDirectory rejects unowned paths and deletes owned temp dirs', async t => {
  await assert.rejects(
    safeDeleteTempDirectory('/repo'),
    /Refusing to delete an unowned temporary directory/,
  )
  await assert.rejects(
    safeDeleteTempDirectory(path.join(os.tmpdir(), 'not-owned-dir')),
    /Refusing to delete an unowned temporary directory/,
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'odai-lint-patch-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  assert.equal(existsSync(dir), true)

  await safeDeleteTempDirectory(dir)
  assert.equal(existsSync(dir), false)
})

test.after(() => {
  hooks.deregister()
})
