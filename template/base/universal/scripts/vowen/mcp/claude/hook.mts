import { StringDecoder } from 'node:string_decoder'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import {
  CLAUDE_NATIVE_CALLBACK_ID,
  CLAUDE_NATIVE_HOOK_EVENT,
  CLAUDE_NATIVE_MAX_MESSAGE_BYTES,
  CLAUDE_NATIVE_PROMPT,
  claudeNativeHookArgs,
  claudeNativeHookEnv,
  claudeNativeHookProblem,
} from './config.mts'
import { resolveClaudeNativeExecutable } from './executable.mts'
import {
  spawnClaudeNativeProcess,
  waitForClaudeNativeCompletion,
} from './process.mts'
import {
  claudeNativeHookIdentity,
  claudeNativeHookMetadataIsExact,
  claudeNativeHookOutputIsAmbiguous,
  claudeNativeHooksMatch,
  claudeNativePromptMessage,
  claudeNativeResultIsZeroApi,
  claudeNativeServerState,
} from './protocol.mts'

export { claudeNativeHookArgs } from './config.mts'

export type {
  ClaudeNativeHookConfig,
  ClaudeNativeHookReceipt,
  ClaudeNativeHookResult,
} from './config.mts'

import type {
  ClaudeNativeHookConfig,
  ClaudeNativeHookReceipt,
  ClaudeNativeHookResult,
} from './config.mts'
import type {
  ClaudeNativeHookIdentity,
  ClaudeNativeJsonRecord,
} from './protocol.mts'

interface PendingRequest {
  readonly kind: 'initialize' | 'status'
}

interface StopOptions {
  readonly detail?: string | undefined
  readonly receipt?: ClaudeNativeHookReceipt | undefined
  readonly value?: string | undefined
}

export function runClaudeNativeHook(
  config: ClaudeNativeHookConfig,
): Promise<ClaudeNativeHookResult> {
  const problem = claudeNativeHookProblem(config)
  if (problem) {
    return Promise.resolve({ outcome: 'failed', problem })
  }
  if (config.signal?.aborted) {
    return Promise.resolve({ outcome: 'cancelled' })
  }
  return executeClaudeNativeHook(config)
}

async function executeClaudeNativeHook(
  config: ClaudeNativeHookConfig,
): Promise<ClaudeNativeHookResult> {
  const executable = resolveClaudeNativeExecutable({
    candidate: config.executable,
  })
  if (!executable) {
    return { outcome: 'unavailable' }
  }
  const launched = spawnClaudeNativeProcess(
    executable,
    [...(config.commandArgs ?? []), ...claudeNativeHookArgs(config)],
    config.cwd,
    claudeNativeHookEnv(config),
  )
  if (!launched) {
    return { outcome: 'unavailable' }
  }
  const task = launched
  const decoder = new StringDecoder('utf8')
  const pending = new Map<string, PendingRequest>()
  let blockedResultSeen = false
  let buffer = ''
  let bytes = 0
  let callbackRequestId: string | undefined
  let callbackResponseSent = false
  let cleanup: Promise<void> | undefined
  const cleanupFailure = new AbortController()
  let hookSettleTimer: ReturnType<typeof setTimeout> | undefined
  let promptSent = false
  let receipt: ClaudeNativeHookReceipt | undefined
  let requestNumber = 0
  let responseSeen = false
  let startedHook: ClaudeNativeHookIdentity | undefined
  let stopped: ClaudeNativeHookResult | undefined
  let successfulHook: string | undefined
  const timer = setTimeout(() => stop('timed-out'), config.timeoutMs)

  function startCleanup(): Promise<void> {
    if (!cleanup) {
      cleanup = task.terminate()
      void cleanup.catch(() => cleanupFailure.abort('cleanup-failed'))
    }
    return cleanup
  }

  function send(value: unknown): void {
    if (!stopped) {
      task.process.stdin.write(`${JSON.stringify(value)}\n`, error => {
        if (error) {
          fail('Native Claude closed its control input.')
        }
      })
    }
  }

  function request(
    kind: PendingRequest['kind'],
    payload: ClaudeNativeJsonRecord,
  ): void {
    requestNumber += 1
    const requestId = `keel_${requestNumber}`
    pending.set(requestId, { kind })
    send({ request: payload, request_id: requestId, type: 'control_request' })
  }

  function stop(
    outcome: ClaudeNativeHookResult['outcome'],
    options: StopOptions = {},
  ): void {
    if (stopped) {
      return
    }
    stopped = {
      outcome,
      ...(options.value === undefined ? {} : { value: options.value }),
      ...(options.detail === undefined ? {} : { problem: options.detail }),
      ...(options.receipt === undefined ? {} : { receipt: options.receipt }),
    }
    clearTimeout(timer)
    clearTimeout(hookSettleTimer)
    config.signal?.removeEventListener('abort', cancel)
    startCleanup()
  }

  function fail(detail: string): void {
    stop('failed', { detail })
  }

  function cancel(): void {
    stop('cancelled')
  }

  function failControlInput(): void {
    fail('Native Claude closed its control input.')
  }

  function maybeComplete(): void {
    if (
      blockedResultSeen &&
      callbackResponseSent &&
      receipt &&
      successfulHook
    ) {
      stop('completed', { receipt, value: successfulHook })
    }
  }

  function blockCallback(): void {
    if (stopped || !callbackRequestId || !successfulHook) {
      return
    }
    callbackResponseSent = true
    send({
      response: {
        request_id: callbackRequestId,
        response: {
          continue: false,
          decision: 'block',
          reason: 'The bounded native MCP hook completed.',
          suppressOutput: true,
        },
        subtype: 'success',
      },
      type: 'control_response',
    })
    maybeComplete()
  }

  function maybeBlockCallback(): void {
    if (
      !callbackRequestId ||
      !successfulHook ||
      callbackResponseSent ||
      hookSettleTimer
    ) {
      return
    }
    hookSettleTimer = setTimeout(blockCallback, 25)
  }

  function sendStatus(): void {
    if (!stopped) {
      request('status', { subtype: 'mcp_status' })
    }
  }

  function handleControlResponse(message: ClaudeNativeJsonRecord): void {
    const response = message['response']
    if (
      !isPlainObject(response) ||
      typeof response['request_id'] !== 'string'
    ) {
      fail('Native Claude returned a malformed control response.')
      return
    }
    const entry = pending.get(response['request_id'])
    if (!entry) {
      fail('Native Claude returned an unknown control response.')
      return
    }
    pending.delete(response['request_id'])
    if (response['subtype'] !== 'success') {
      fail('Native Claude rejected a control request.')
      return
    }
    if (entry.kind === 'initialize') {
      sendStatus()
      return
    }
    const status = claudeNativeServerState(response['response'], config)
    if (status === 'pending') {
      setTimeout(sendStatus, 25)
    } else if (status === 'failed') {
      fail('Native Claude did not connect the exact MCP server and tool.')
    } else if (!promptSent) {
      promptSent = true
      send(claudeNativePromptMessage())
    }
  }

  function handleControlRequest(message: ClaudeNativeJsonRecord): void {
    const requestId = message['request_id']
    const callbackRequest = message['request']
    if (
      typeof requestId !== 'string' ||
      !isPlainObject(callbackRequest) ||
      callbackRequest['subtype'] !== 'hook_callback' ||
      callbackRequest['callback_id'] !== CLAUDE_NATIVE_CALLBACK_ID ||
      !isPlainObject(callbackRequest['input']) ||
      callbackRequest['input']['hook_event_name'] !==
        CLAUDE_NATIVE_HOOK_EVENT ||
      callbackRequest['input']['prompt'] !== CLAUDE_NATIVE_PROMPT ||
      callbackRequestId
    ) {
      fail('Native Claude requested an unexpected callback.')
      return
    }
    callbackRequestId = requestId
    maybeBlockCallback()
  }

  function handleHookResponse(
    message: ClaudeNativeJsonRecord,
    identity: ClaudeNativeHookIdentity,
  ): void {
    if (
      !startedHook ||
      !claudeNativeHooksMatch(startedHook, identity) ||
      responseSeen
    ) {
      fail('Native Claude returned an uncorrelated hook response.')
      return
    }
    responseSeen = true
    const stdout = message['stdout']
    const stderr = message['stderr']
    if (claudeNativeHookOutputIsAmbiguous(message['output'], stdout)) {
      fail('Native Claude returned ambiguous hook control output.')
    } else if (
      message['outcome'] === 'success' &&
      typeof stdout === 'string' &&
      stdout.length > 0 &&
      (stderr === '' || stderr === undefined)
    ) {
      successfulHook = stdout
      maybeBlockCallback()
    } else {
      fail('Native Claude reported a failed, empty, or cancelled hook.')
    }
  }

  function handleHookMessage(message: ClaudeNativeJsonRecord): void {
    const identity = claudeNativeHookIdentity(message)
    if (!identity || !claudeNativeHookMetadataIsExact(identity)) {
      fail('Native Claude returned malformed or foreign hook metadata.')
      return
    }
    if (message['subtype'] === 'hook_started') {
      if (startedHook) {
        fail('Native Claude returned a duplicate or foreign hook start.')
        return
      }
      startedHook = identity
    } else if (message['subtype'] === 'hook_response') {
      handleHookResponse(message, identity)
    } else {
      fail('Native Claude returned an uncorrelated hook response.')
    }
  }

  function handleResultMessage(value: ClaudeNativeJsonRecord): void {
    if (blockedResultSeen || !claudeNativeResultIsZeroApi(value)) {
      fail('Native Claude reached a model-backed or malformed result event.')
      return
    }
    blockedResultSeen = true
    receipt = { durationApiMs: 0, numTurns: 0, totalCostUsd: 0 }
    maybeComplete()
  }

  function handleSystemMessage(value: ClaudeNativeJsonRecord): void {
    if (value['subtype'] === 'informational' || value['subtype'] === 'init') {
      return
    }
    if (
      value['subtype'] !== 'hook_response' &&
      value['subtype'] !== 'hook_started'
    ) {
      fail('Native Claude returned an unexpected system event.')
      return
    }
    handleHookMessage(value)
  }

  function handleMessage(value: unknown): void {
    if (!isPlainObject(value) || typeof value['type'] !== 'string') {
      fail('Native Claude returned malformed JSON.')
      return
    }
    switch (value['type']) {
      case 'assistant':
        fail(
          'Native Claude reached an assistant event instead of stopping at hooks.',
        )
        break
      case 'control_cancel_request':
        fail('Native Claude cancelled the blocking callback.')
        break
      case 'control_request':
        handleControlRequest(value)
        break
      case 'control_response':
        handleControlResponse(value)
        break
      case 'result':
        handleResultMessage(value)
        break
      case 'system':
        handleSystemMessage(value)
        break
      default:
        fail('Native Claude returned an unexpected event.')
    }
  }

  function countBytes(chunk: Buffer): boolean {
    bytes += chunk.length
    if (bytes <= CLAUDE_NATIVE_MAX_MESSAGE_BYTES) {
      return true
    }
    stop('output-limit')
    return false
  }

  function captureStdout(chunk: Buffer): void {
    if (stopped || !countBytes(chunk)) {
      return
    }
    buffer += decoder.write(chunk)
    let newline = buffer.indexOf('\n')
    while (!stopped && newline >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line.trim()) {
        try {
          handleMessage(JSON.parse(line) as unknown)
        } catch {
          fail('Native Claude returned invalid JSON.')
        }
      }
      newline = buffer.indexOf('\n')
    }
  }

  function captureStderr(chunk: Buffer): void {
    if (!stopped) {
      countBytes(chunk)
    }
  }

  task.process.stdout.on('data', captureStdout)
  task.process.stderr.on('data', captureStderr)
  task.process.stdin.on('error', failControlInput)
  config.signal?.addEventListener('abort', cancel, { once: true })
  if (config.signal?.aborted) {
    cancel()
  } else {
    request('initialize', {
      hooks: {
        [CLAUDE_NATIVE_HOOK_EVENT]: [
          {
            hookCallbackIds: [CLAUDE_NATIVE_CALLBACK_ID],
            // oxlint-disable-next-line keel/prefer-undefined-over-null -- Claude requires null to match every prompt callback.
            matcher: null,
            timeout: Math.max(1, Math.ceil(config.timeoutMs / 1000)),
          },
        ],
      },
      subtype: 'initialize',
    })
  }
  try {
    const closed = await waitForClaudeNativeCompletion(
      AbortSignal.any([task.completion, cleanupFailure.signal]),
    )
    if (closed === 'cleanup-failed') {
      stopped = {
        outcome: 'failed',
        problem: 'Native Claude process-tree cleanup failed.',
      }
    }
    if (closed === 'error' && !stopped) {
      stopped = { outcome: 'unavailable' }
    }
  } finally {
    clearTimeout(timer)
    clearTimeout(hookSettleTimer)
    config.signal?.removeEventListener('abort', cancel)
    task.process.stdout.removeListener('data', captureStdout)
    task.process.stderr.removeListener('data', captureStderr)
    task.process.stdin.removeListener('error', failControlInput)
    startCleanup()
  }
  if (!stopped) {
    stopped = {
      outcome: 'failed',
      problem: 'Native Claude closed before the hook completed.',
    }
  }
  try {
    await startCleanup()
  } catch {
    return {
      outcome: 'failed',
      problem: 'Native Claude process-tree cleanup failed.',
    }
  }
  return stopped
}
