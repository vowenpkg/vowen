/**
 * @file Own and terminate one native Claude process group without buffering its
 *   output.
 */

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn as spawnChildProcess } from 'node:child_process'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

import type { ChildProcessWithoutNullStreams } from 'node:child_process'

const TERM_GRACE_MS = 1000
const KILL_GRACE_MS = 500

export interface ClaudeNativeProcess {
  readonly completion: AbortSignal
  readonly process: ChildProcessWithoutNullStreams
  terminate(): Promise<void>
}

interface ReleasableClaudeNativeProcess {
  readonly stdin: { destroy(): unknown }
  readonly stdout: { destroy(): unknown }
  readonly stderr: { destroy(): unknown }
  unref(): unknown
}

export function releaseClaudeNativeProcess(
  child: ReleasableClaudeNativeProcess,
): void {
  child.stdin.destroy()
  child.stdout.destroy()
  child.stderr.destroy()
  child.unref()
}

export function waitForClaudeNativeCompletion(
  signal: AbortSignal,
): Promise<'closed' | 'error' | 'cleanup-failed'> {
  if (signal.aborted) {
    return Promise.resolve(
      signal.reason as 'closed' | 'error' | 'cleanup-failed',
    )
  }
  return new Promise(resolve => {
    signal.addEventListener(
      'abort',
      () => resolve(signal.reason as 'closed' | 'error' | 'cleanup-failed'),
      { once: true },
    )
  })
}

function signalProcessGroup(groupId: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-groupId, signal)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return false
    }
    throw error
  }
}

function processGroupIsAlive(groupId: number): boolean {
  try {
    process.kill(-groupId, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') {
      return false
    }
    if (code === 'EPERM') {
      return true
    }
    throw error
  }
}

async function waitForProcessGroup(
  groupId: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (processGroupIsAlive(groupId) && Date.now() < deadline) {
    await sleep(25)
  }
  return processGroupIsAlive(groupId)
}

async function terminateProcessGroup(groupId: number): Promise<void> {
  if (!signalProcessGroup(groupId, 'SIGTERM')) {
    return
  }
  if (!(await waitForProcessGroup(groupId, TERM_GRACE_MS))) {
    return
  }
  signalProcessGroup(groupId, 'SIGKILL')
  if (await waitForProcessGroup(groupId, KILL_GRACE_MS)) {
    throw new Error(
      'What: native Claude cleanup failed. Where: owned process group. Saw: live processes after SIGKILL; wanted complete teardown. Fix: stop the reported native session before retrying.',
    )
  }
}

export function spawnClaudeNativeProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): ClaudeNativeProcess | undefined {
  if (isWin32()) {
    return undefined
  }
  const child = spawnChildProcess(command, [...args], {
    cwd,
    detached: true,
    env,
    stdio: 'pipe',
  })
  const completion = new AbortController()
  const closed = new Promise<'closed' | 'error'>(resolve => {
    child.once('close', () => {
      completion.abort('closed')
      resolve('closed')
    })
    child.once('error', () => {
      completion.abort('error')
      resolve('error')
    })
  })
  const groupId = child.pid
  return {
    completion: completion.signal,
    process: child,
    async terminate() {
      releaseClaudeNativeProcess(child)
      if (groupId !== undefined) {
        await terminateProcessGroup(groupId)
      }
      await closed
    },
  }
}
