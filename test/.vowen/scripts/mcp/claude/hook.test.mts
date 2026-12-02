import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { ClaudeNativeHookConfig } from '../../../../../.vowen/scripts/mcp/claude/config.mts'
import type { ClaudeNativeProcess } from '../../../../../.vowen/scripts/mcp/claude/process.mts'

interface FakeStdin extends EventEmitter {
  writes: string[]
  writeError: Error | undefined
  write(chunk: string, callback?: (error?: Error | null) => void): boolean
}

interface FakeProcessHandle {
  completionController: AbortController
  emitStderr(data: string | Buffer): void
  emitStdout(data: string | Buffer): void
  emitStdoutJson(value: unknown): void
  process: {
    stderr: EventEmitter
    stdin: FakeStdin
    stdout: EventEmitter
  }
  task: ClaudeNativeProcess
}

interface HookMockState {
  executable: string | undefined
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    cwd: string
    env: NodeJS.ProcessEnv
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ) => ClaudeNativeProcess | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.claudeHookMocks')

const mockState: HookMockState = {
  executable: '/usr/local/bin/claude',
  spawnCalls: [],
  spawnHandler: () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hook-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claudeHookMocks')]
          export function resolveClaudeNativeExecutable() {
            return state.executable
          }
        `,
      }
    }
    if (url === 'mock:hook-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claudeHookMocks')]
          export function spawnClaudeNativeProcess(command, args, cwd, env) {
            state.spawnCalls.push({ command, args, cwd, env })
            return state.spawnHandler(command, args, cwd, env)
          }
          export function waitForClaudeNativeCompletion(signal) {
            if (signal.aborted) {
              return Promise.resolve(signal.reason)
            }
            return new Promise(resolve => {
              signal.addEventListener(
                'abort',
                () => resolve(signal.reason),
                { once: true },
              )
            })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/claude/config.mts') &&
      specifier === '../../ai/spawn.mjs'
    ) {
      return nextResolve('../../ai/spawn.mts', context)
    }
    if (context.parentURL?.endsWith('/.vowen/scripts/mcp/claude/hook.mts')) {
      if (specifier === './executable.mts') {
        return { shortCircuit: true, url: 'mock:hook-executable' }
      }
      if (specifier === './process.mts') {
        return { shortCircuit: true, url: 'mock:hook-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CLAUDE_NATIVE_CALLBACK_ID,
  CLAUDE_NATIVE_HOOK_EVENT,
  CLAUDE_NATIVE_MAX_MESSAGE_BYTES,
  CLAUDE_NATIVE_PROMPT,
} = await import('../../../../../.vowen/scripts/mcp/claude/config.mts')
const { claudeNativeHookArgs, runClaudeNativeHook } =
  await import('../../../../../.vowen/scripts/mcp/claude/hook.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeConfig(
  overrides: Partial<ClaudeNativeHookConfig> = {},
): ClaudeNativeHookConfig {
  return {
    cwd: '/tmp/vowen-hook-test',
    env: { PATH: '/usr/bin' },
    input: { query: 'hello' },
    server: { args: [], command: 'vowen-mcp', kind: 'stdio' },
    serverName: 'vowen',
    timeoutMs: 2000,
    toolName: 'search_docs',
    ...overrides,
  }
}

function createFakeProcess(options?: {
  onWrite?: (
    message: Record<string, unknown>,
    handle: FakeProcessHandle,
  ) => void
  terminate?: (handle: FakeProcessHandle) => Promise<void>
}): FakeProcessHandle {
  const completionController = new AbortController()
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const stdin = new EventEmitter() as FakeStdin
  stdin.writes = []
  stdin.writeError = undefined

  const handle: FakeProcessHandle = {
    completionController,
    emitStderr(data) {
      stderr.emit('data', Buffer.isBuffer(data) ? data : Buffer.from(data))
    },
    emitStdout(data) {
      stdout.emit('data', Buffer.isBuffer(data) ? data : Buffer.from(data))
    },
    emitStdoutJson(value) {
      handle.emitStdout(`${JSON.stringify(value)}\n`)
    },
    process: { stderr, stdin, stdout },
    task: {
      completion: completionController.signal,
      process: {
        stderr,
        stdin,
        stdout,
      } as unknown as ClaudeNativeProcess['process'],
      terminate: async () => {
        if (options?.terminate) {
          await options.terminate(handle)
          return
        }
        completionController.abort('closed')
      },
    },
  }

  stdin.write = (chunk: string, callback?: (error?: Error | null) => void) => {
    stdin.writes.push(chunk)
    if (stdin.writeError) {
      callback?.(stdin.writeError)
      return false
    }
    callback?.()
    if (options?.onWrite) {
      for (const line of chunk.split('\n')) {
        if (line.trim()) {
          options.onWrite(JSON.parse(line) as Record<string, unknown>, handle)
        }
      }
    }
    return true
  }

  return handle
}

function resetMocks(): void {
  mockState.executable = '/usr/local/bin/claude'
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => undefined
}

function validHookIdentity(id = 'hook-1'): Record<string, unknown> {
  return {
    hook_event: CLAUDE_NATIVE_HOOK_EVENT,
    hook_id: id,
    hook_name: CLAUDE_NATIVE_HOOK_EVENT,
  }
}

function validHookCallback(requestId = 'cb-1'): Record<string, unknown> {
  return {
    request: {
      callback_id: CLAUDE_NATIVE_CALLBACK_ID,
      input: {
        hook_event_name: CLAUDE_NATIVE_HOOK_EVENT,
        prompt: CLAUDE_NATIVE_PROMPT,
      },
      subtype: 'hook_callback',
    },
    request_id: requestId,
    type: 'control_request',
  }
}

function zeroApiResult(): Record<string, unknown> {
  return {
    duration_api_ms: 0,
    is_error: false,
    num_turns: 0,
    stop_reason: null,
    subtype: 'success',
    total_cost_usd: 0,
    type: 'result',
  }
}

test('hook module re-exports claudeNativeHookArgs and validates config and pre-aborted signal', async () => {
  resetMocks()
  assert.equal(typeof claudeNativeHookArgs, 'function')

  const invalidResult = await runClaudeNativeHook(makeConfig({ timeoutMs: 0 }))
  assert.equal(invalidResult.outcome, 'failed')
  assert.match(invalidResult.problem ?? '', /invalid native hook deadline/)

  const preAborted = new AbortController()
  preAborted.abort('stop')
  assert.deepEqual(
    await runClaudeNativeHook(makeConfig({ signal: preAborted.signal })),
    { outcome: 'cancelled' },
  )

  mockState.executable = undefined
  assert.deepEqual(await runClaudeNativeHook(makeConfig()), {
    outcome: 'unavailable',
  })

  mockState.executable = '/usr/local/bin/claude'
  mockState.spawnHandler = () => undefined
  assert.deepEqual(await runClaudeNativeHook(makeConfig()), {
    outcome: 'unavailable',
  })
})

test('runClaudeNativeHook completes standard handshake with pending status, chunked JSON, and informational events', async () => {
  resetMocks()
  let statusChecks = 0

  mockState.spawnHandler = () => {
    const handle = createFakeProcess({
      onWrite(message, proc) {
        if (message['type'] === 'control_request') {
          const req = message['request'] as Record<string, unknown>
          const requestId = message['request_id']
          if (req['subtype'] === 'initialize') {
            proc.emitStdout('\n   \n')
            proc.emitStdoutJson({ subtype: 'init', type: 'system' })
            proc.emitStdoutJson({ subtype: 'informational', type: 'system' })
            proc.emitStdoutJson({
              response: { request_id: requestId, subtype: 'success' },
              type: 'control_response',
            })
            return
          }
          if (req['subtype'] === 'mcp_status') {
            statusChecks += 1
            const statusPayload =
              statusChecks === 1
                ? { mcpServers: [{ name: 'vowen', status: 'pending' }] }
                : {
                    mcpServers: [
                      {
                        name: 'vowen',
                        status: 'connected',
                        tools: [{ name: 'search_docs' }],
                      },
                    ],
                  }
            proc.emitStdoutJson({
              response: {
                request_id: requestId,
                response: statusPayload,
                subtype: 'success',
              },
              type: 'control_response',
            })
            return
          }
        }
        if (message['type'] === 'user') {
          const started = JSON.stringify({
            ...validHookIdentity(),
            subtype: 'hook_started',
            type: 'system',
          })
          proc.emitStdout(started.slice(0, 12))
          proc.emitStdout(`${started.slice(12)}\n`)
          proc.emitStdoutJson(validHookCallback())
          proc.emitStdoutJson({
            ...validHookIdentity(),
            outcome: 'success',
            stderr: '',
            stdout: '{"answer":42}',
            subtype: 'hook_response',
            type: 'system',
          })
          return
        }
        if (message['type'] === 'control_response') {
          proc.emitStdoutJson(zeroApiResult())
        }
      },
    })
    return handle.task
  }

  const result = await runClaudeNativeHook(
    makeConfig({ commandArgs: ['--model', 'sonnet'] }),
  )
  assert.deepEqual(result, {
    outcome: 'completed',
    receipt: { durationApiMs: 0, numTurns: 0, totalCostUsd: 0 },
    value: '{"answer":42}',
  })
  assert.equal(statusChecks, 2)
  assert.equal(mockState.spawnCalls[0]?.args[0], '--model')
})

test('runClaudeNativeHook completes when hook_response and result arrive before hook_callback', async () => {
  resetMocks()
  mockState.spawnHandler = () => {
    const handle = createFakeProcess({
      onWrite(message, proc) {
        if (message['type'] === 'control_request') {
          const req = message['request'] as Record<string, unknown>
          const requestId = message['request_id']
          if (req['subtype'] === 'initialize') {
            proc.emitStdoutJson({
              response: { request_id: requestId, subtype: 'success' },
              type: 'control_response',
            })
          } else if (req['subtype'] === 'mcp_status') {
            proc.emitStdoutJson({
              response: {
                request_id: requestId,
                response: {
                  mcpServers: [
                    {
                      name: 'vowen',
                      status: 'connected',
                      tools: [{ name: 'search_docs' }],
                    },
                  ],
                },
                subtype: 'success',
              },
              type: 'control_response',
            })
          }
        } else if (message['type'] === 'user') {
          proc.emitStdoutJson({
            ...validHookIdentity(),
            subtype: 'hook_started',
            type: 'system',
          })
          proc.emitStdoutJson({
            ...validHookIdentity(),
            outcome: 'success',
            stdout: '{"ok":true}',
            subtype: 'hook_response',
            type: 'system',
          })
          proc.emitStdoutJson(zeroApiResult())
          proc.emitStdoutJson(validHookCallback())
        }
      },
    })
    return handle.task
  }

  const result = await runClaudeNativeHook(makeConfig())
  assert.deepEqual(result, {
    outcome: 'completed',
    receipt: { durationApiMs: 0, numTurns: 0, totalCostUsd: 0 },
    value: '{"ok":true}',
  })
})

test('runClaudeNativeHook handles cancellation before listener setup, during run, and timeout', async () => {
  resetMocks()
  const lateAbort = new AbortController()
  mockState.spawnHandler = () => {
    const handle = createFakeProcess()
    lateAbort.abort()
    return handle.task
  }
  assert.deepEqual(
    await runClaudeNativeHook(makeConfig({ signal: lateAbort.signal })),
    { outcome: 'cancelled' },
  )

  const asyncAbort = new AbortController()
  mockState.spawnHandler = () => {
    const handle = createFakeProcess()
    setTimeout(() => asyncAbort.abort(), 10)
    return handle.task
  }
  assert.deepEqual(
    await runClaudeNativeHook(makeConfig({ signal: asyncAbort.signal })),
    { outcome: 'cancelled' },
  )

  mockState.spawnHandler = () => createFakeProcess().task
  assert.deepEqual(await runClaudeNativeHook(makeConfig({ timeoutMs: 25 })), {
    outcome: 'timed-out',
  })
})

test('runClaudeNativeHook enforces output-limit on stdout and stderr and ignores trailing data', async () => {
  resetMocks()
  mockState.spawnHandler = () => {
    const handle = createFakeProcess({
      onWrite(_message, proc) {
        proc.emitStdout(Buffer.alloc(CLAUDE_NATIVE_MAX_MESSAGE_BYTES + 1, 'a'))
        proc.emitStdout('ignored after stop\n')
        proc.emitStderr('ignored stderr after stop\n')
      },
    })
    return handle.task
  }
  assert.deepEqual(await runClaudeNativeHook(makeConfig()), {
    outcome: 'output-limit',
  })

  mockState.spawnHandler = () => {
    const handle = createFakeProcess({
      onWrite(_message, proc) {
        proc.emitStderr(Buffer.alloc(CLAUDE_NATIVE_MAX_MESSAGE_BYTES + 1, 'b'))
      },
    })
    return handle.task
  }
  assert.deepEqual(await runClaudeNativeHook(makeConfig()), {
    outcome: 'output-limit',
  })
})

test('runClaudeNativeHook fails on malformed JSON, unexpected events, and control protocol errors', async () => {
  const scenarios: Array<{
    expectedProblem: RegExp
    emit: (requestId: unknown, handle: FakeProcessHandle) => void
  }> = [
    {
      emit: (_id, proc) => proc.emitStdout('{not-valid-json\n'),
      expectedProblem: /invalid JSON/,
    },
    {
      emit: (_id, proc) => proc.emitStdoutJson(123),
      expectedProblem: /malformed JSON/,
    },
    {
      emit: (_id, proc) => proc.emitStdoutJson({ type: 'assistant' }),
      expectedProblem: /assistant event/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({ type: 'control_cancel_request' }),
      expectedProblem: /cancelled the blocking callback/,
    },
    {
      emit: (_id, proc) => proc.emitStdoutJson({ type: 'mystery' }),
      expectedProblem: /unexpected event/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({ response: 'bad', type: 'control_response' }),
      expectedProblem: /malformed control response/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({
          response: { request_id: 'unknown', subtype: 'success' },
          type: 'control_response',
        }),
      expectedProblem: /unknown control response/,
    },
    {
      emit: (id, proc) =>
        proc.emitStdoutJson({
          response: { request_id: id, subtype: 'error' },
          type: 'control_response',
        }),
      expectedProblem: /rejected a control request/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({
          request: { subtype: 'other' },
          request_id: 'cb-bad',
          type: 'control_request',
        }),
      expectedProblem: /unexpected callback/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({ subtype: 'other', type: 'system' }),
      expectedProblem: /unexpected system event/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({
          hook_event: 'WrongEvent',
          hook_id: 'h1',
          hook_name: 'WrongName',
          subtype: 'hook_started',
          type: 'system',
        }),
      expectedProblem: /malformed or foreign hook metadata/,
    },
    {
      emit: (_id, proc) => {
        proc.emitStdoutJson({
          ...validHookIdentity('h1'),
          subtype: 'hook_started',
          type: 'system',
        })
        proc.emitStdoutJson({
          ...validHookIdentity('h2'),
          subtype: 'hook_started',
          type: 'system',
        })
      },
      expectedProblem: /duplicate or foreign hook start/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({
          ...validHookIdentity('h1'),
          outcome: 'success',
          stdout: 'ok',
          subtype: 'hook_response',
          type: 'system',
        }),
      expectedProblem: /uncorrelated hook response/,
    },
    {
      emit: (_id, proc) => {
        proc.emitStdoutJson({
          ...validHookIdentity('h1'),
          subtype: 'hook_started',
          type: 'system',
        })
        proc.emitStdoutJson({
          ...validHookIdentity('h1'),
          outcome: 'success',
          output: { continue: true },
          stdout: 'ok',
          subtype: 'hook_response',
          type: 'system',
        })
      },
      expectedProblem: /ambiguous hook control output/,
    },
    {
      emit: (_id, proc) => {
        proc.emitStdoutJson({
          ...validHookIdentity('h1'),
          subtype: 'hook_started',
          type: 'system',
        })
        proc.emitStdoutJson({
          ...validHookIdentity('h1'),
          outcome: 'error',
          stdout: '',
          subtype: 'hook_response',
          type: 'system',
        })
      },
      expectedProblem: /failed, empty, or cancelled hook/,
    },
    {
      emit: (_id, proc) =>
        proc.emitStdoutJson({ ...zeroApiResult(), is_error: true }),
      expectedProblem: /model-backed or malformed result/,
    },
  ]

  for (const scenario of scenarios) {
    resetMocks()
    mockState.spawnHandler = () =>
      createFakeProcess({
        onWrite(message, proc) {
          if (message['type'] === 'control_request') {
            scenario.emit(message['request_id'], proc)
          }
        },
      }).task

    const result = await runClaudeNativeHook(makeConfig())
    assert.equal(result.outcome, 'failed')
    assert.match(result.problem ?? '', scenario.expectedProblem)
  }
})

test('runClaudeNativeHook fails when MCP server fails to connect', async () => {
  resetMocks()
  mockState.spawnHandler = () =>
    createFakeProcess({
      onWrite(message, proc) {
        const req = message['request'] as Record<string, unknown>
        if (req['subtype'] === 'initialize') {
          proc.emitStdoutJson({
            response: { request_id: message['request_id'], subtype: 'success' },
            type: 'control_response',
          })
        } else if (req['subtype'] === 'mcp_status') {
          proc.emitStdoutJson({
            response: {
              request_id: message['request_id'],
              response: { mcpServers: [] },
              subtype: 'success',
            },
            type: 'control_response',
          })
        }
      },
    }).task

  const result = await runClaudeNativeHook(makeConfig())
  assert.equal(result.outcome, 'failed')
  assert.match(result.problem ?? '', /did not connect/)
})

test('runClaudeNativeHook handles stdin write error, stdin error event, early close, spawn error, and cleanup failure', async () => {
  resetMocks()
  mockState.spawnHandler = () => {
    const handle = createFakeProcess()
    handle.process.stdin.writeError = new Error('EPIPE')
    return handle.task
  }
  const writeErrResult = await runClaudeNativeHook(makeConfig())
  assert.equal(writeErrResult.outcome, 'failed')
  assert.match(writeErrResult.problem ?? '', /closed its control input/)

  mockState.spawnHandler = () => {
    const handle = createFakeProcess()
    queueMicrotask(() => handle.process.stdin.emit('error', new Error('EPIPE')))
    return handle.task
  }
  const stdinErrResult = await runClaudeNativeHook(makeConfig())
  assert.equal(stdinErrResult.outcome, 'failed')
  assert.match(stdinErrResult.problem ?? '', /closed its control input/)

  mockState.spawnHandler = () => {
    const handle = createFakeProcess()
    queueMicrotask(() => handle.completionController.abort('closed'))
    return handle.task
  }
  const earlyCloseResult = await runClaudeNativeHook(makeConfig())
  assert.equal(earlyCloseResult.outcome, 'failed')
  assert.match(earlyCloseResult.problem ?? '', /closed before the hook/)

  mockState.spawnHandler = () => {
    const handle = createFakeProcess()
    queueMicrotask(() => handle.completionController.abort('error'))
    return handle.task
  }
  assert.deepEqual(await runClaudeNativeHook(makeConfig()), {
    outcome: 'unavailable',
  })

  mockState.spawnHandler = () => {
    const handle = createFakeProcess({
      async terminate() {
        throw new Error('kill failed')
      },
    })
    queueMicrotask(() => handle.process.stdin.emit('error', new Error('EPIPE')))
    return handle.task
  }
  const cleanupFailResult = await runClaudeNativeHook(makeConfig())
  assert.equal(cleanupFailResult.outcome, 'failed')
  assert.match(cleanupFailResult.problem ?? '', /cleanup failed/)

  mockState.spawnHandler = () => {
    const handle = createFakeProcess({
      async terminate() {
        throw new Error('post-close kill failed')
      },
    })
    queueMicrotask(() => handle.completionController.abort('closed'))
    return handle.task
  }
  const postCloseCleanupFail = await runClaudeNativeHook(makeConfig())
  assert.equal(postCloseCleanupFail.outcome, 'failed')
  assert.match(postCloseCleanupFail.problem ?? '', /cleanup failed/)
})
