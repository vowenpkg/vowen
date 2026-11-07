import { spawn as spawnChildProcess } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { resolveSanitizedExecutable } from '@fleet/lib-stable/exe/path/sanitize'
import { getAbortSignal } from '@fleet/lib-stable/process/abort'
import { stripAnsi } from '@fleet/lib-stable/term/ansi/strip'

export interface BoundedMcpCommandConfig {
  readonly cwd: string
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly maxBuffer: number
  readonly signal?: AbortSignal | undefined
  readonly timeout: number
}

export interface BoundedMcpCommandResult {
  readonly code: number
  readonly stderr: string
  readonly stdout: string
}

export async function runBoundedMcpCommand(
  command: string,
  args: readonly string[],
  config: BoundedMcpCommandConfig,
): Promise<BoundedMcpCommandResult> {
  const signal = config.signal
    ? AbortSignal.any([getAbortSignal(), config.signal])
    : getAbortSignal()
  signal.throwIfAborted()
  const env = config.env ?? safeProcessEnv()
  const resolved = path.isAbsolute(command)
    ? { binPath: command, env }
    : resolveSanitizedExecutable(command, {
        env,
        untrustedFallback: 'shadowBins',
        untrustedRoot: config.cwd,
      })
  if (!resolved.binPath) {
    throw new Error('MCP command executable is unavailable.')
  }
  const grouped = !isWin32()
  let finish: (result: BoundedMcpCommandResult) => void = () => {}
  let fail: (error: unknown) => void = () => {}
  const result = new Promise<BoundedMcpCommandResult>((resolve, reject) => {
    finish = resolve
    fail = reject
  })
  const child = spawnChildProcess(resolved.binPath, [...args], {
    cwd: config.cwd,
    detached: grouped,
    env: resolved.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stdoutChunks: Buffer[] = []
  const stderrChunks: Buffer[] = []
  child.once('error', fail)
  child.once('close', code => {
    if (code === null) {
      fail(new Error('MCP command was terminated.'))
      return
    }
    finish({
      code,
      stderr: stripAnsi(Buffer.concat(stderrChunks).toString('utf8')),
      stdout: stripAnsi(Buffer.concat(stdoutChunks).toString('utf8')),
    })
  })
  const closed = new Promise<void>(resolve =>
    child.once('close', () => resolve()),
  )
  let cleanup: Promise<void> | undefined
  let timeoutError: Error | undefined
  let outputError: Error | undefined
  let outputBytes = 0

  function countOutput(chunk: Buffer, chunks: Buffer[]): void {
    if (outputError) {
      return
    }
    outputBytes += Buffer.byteLength(chunk)
    if (outputBytes > config.maxBuffer && !outputError) {
      outputError = new Error('MCP command exceeded its output limit.')
      startCleanup()
      return
    }
    chunks.push(chunk)
  }

  child.stdout.on('data', (chunk: Buffer) => countOutput(chunk, stdoutChunks))
  child.stderr.on('data', (chunk: Buffer) => countOutput(chunk, stderrChunks))

  function signalChild(value: NodeJS.Signals | 0): boolean {
    if (child.pid === undefined) {
      return false
    }
    try {
      if (grouped) {
        process.kill(-child.pid, value)
        return true
      }
      return child.exitCode === null && child.signalCode === null
        ? child.kill(value)
        : false
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
        return false
      }
      throw error
    }
  }

  async function waitForExit(): Promise<boolean> {
    const deadline = Date.now() + 500
    while (signalChild(0)) {
      if (Date.now() >= deadline) {
        return false
      }
      await sleep(25)
    }
    return true
  }

  async function terminate(): Promise<void> {
    if (signalChild('SIGTERM') && !(await waitForExit())) {
      signalChild('SIGKILL')
      if (!(await waitForExit())) {
        throw new Error('MCP command process cleanup failed.')
      }
    }
    await closed
  }

  function startCleanup(): void {
    cleanup ??= terminate()
    void cleanup.catch(error => {
      child.stdout?.destroy()
      child.stderr?.destroy()
      child.unref()
      fail(error)
    })
  }

  const timer = setTimeout(() => {
    timeoutError = new Error('MCP command timed out.')
    startCleanup()
  }, config.timeout)
  signal.addEventListener('abort', startCleanup, { once: true })
  if (signal.aborted) {
    startCleanup()
  }
  try {
    const outcome = await result
    signal.throwIfAborted()
    if (timeoutError || outputError) {
      throw timeoutError ?? outputError
    }
    return outcome
  } catch (error) {
    signal.throwIfAborted()
    throw timeoutError ?? outputError ?? error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', startCleanup)
    await cleanup
  }
}
